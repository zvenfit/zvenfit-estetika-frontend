import { ExportResultCode } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import {
  AggregationTemporality,
  MeterProvider,
  MetricReader,
  type PushMetricExporter,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createMetricsAgent, type BeforeConnect } from './metrics-agent';

import type { Meter, MetricAttributes } from '@opentelemetry/api';

const METER_NAME = 'zvenfit-estetika-telegram-lead';
const METER_VERSION = '1';

export interface MetricsTransport {
  recordGauge(name: string, value: number, attributes?: MetricAttributes): void;
  flush(): Promise<void>;
}

export interface MetricsTransportOptions {
  endpoint: string;
  headers: Record<string, string>;
  timeoutMs: number;
}

type MetricsExporterFactory = (
  options: MetricsTransportOptions,
  signal: AbortSignal,
  beforeConnect: BeforeConnect,
) => PushMetricExporter;

type MetricsFlushPhase = 'collect' | 'export' | 'force_flush' | 'shutdown';

class OneShotMetricReader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}

  protected async onShutdown(): Promise<void> {}
}

class OtelMetricsTransport implements MetricsTransport {
  private readonly gauges = new Map<string, ReturnType<Meter['createGauge']>>();
  private readonly provider: MeterProvider;
  private readonly reader: MetricReader;
  private readonly exporter: PushMetricExporter;
  private readonly options: MetricsTransportOptions;
  private readonly controller = new AbortController();
  private flushPromise?: Promise<void>;
  private shutdownPromise?: Promise<PromiseSettledResult<void>[]>;
  private readonly meter: Meter;
  // Monotonic milliseconds (performance.now()): a wall-clock change must not
  // move the deadline. Infinity until flush() starts the budget.
  private deadlineAt = Number.POSITIVE_INFINITY;
  private phase: MetricsFlushPhase = 'collect';
  // The first real failure outlives a cleanup that later runs out of budget.
  private failure?: Error;

  public constructor(
    provider: MeterProvider,
    reader: MetricReader,
    exporterFactory: MetricsExporterFactory,
    meter: Meter,
    options: MetricsTransportOptions,
  ) {
    this.provider = provider;
    this.reader = reader;
    this.meter = meter;
    this.options = options;
    // Built before the budget starts: the SDK constructor reads the OTLP TLS
    // files synchronously, and that time must not be charged to flush().
    this.exporter = exporterFactory(options, this.controller.signal, () => this.abortIfExpired());
  }

  public recordGauge(name: string, value: number, attributes?: MetricAttributes): void {
    if (this.flushPromise) {
      return;
    }
    let gauge = this.gauges.get(name);
    if (!gauge) {
      gauge = this.meter.createGauge(name);
      this.gauges.set(name, gauge);
    }
    gauge.record(value, attributes);
  }

  public flush(): Promise<void> {
    this.flushPromise ??= this.flushOnce();

    return this.flushPromise;
  }

  private async flushOnce(): Promise<void> {
    this.deadlineAt = performance.now() + this.options.timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = this.failure ?? timeoutError(this.phase);
        // Set the outcome before aborting: the SDK can treat a truncated 2xx
        // response as success. Its late callback must never win this race.
        reject(error);
        this.controller.abort(error);
      }, this.options.timeoutMs);
    });
    try {
      await Promise.race([this.exportAndShutdown(), deadline]);
    } finally {
      clearTimeout(timer);
      this.controller.abort();
      // Start cleanup even if collect/forceFlush never returns. This promise
      // always fulfills with settled results; late failures remain observed.
      void this.shutdown();
    }
  }

  private remainingMs(): number {
    return Math.max(1, this.deadlineAt - performance.now());
  }

  // The deadline timer can run late when synchronous work blocks the event loop,
  // so the clock is also checked before export, before every new connection and
  // when a result arrives (see expireIfLate).
  private abortIfExpired(): void {
    if (performance.now() >= this.deadlineAt && !this.controller.signal.aborted) {
      this.controller.abort(this.failure ?? timeoutError(this.phase));
    }
  }

  // A result that arrives strictly after the deadline is a timeout even if the
  // delayed timer has not aborted yet; one exactly at the deadline still counts.
  // Starting work uses >= (abortIfExpired), accepting its result uses >.
  private expireIfLate(): void {
    if (performance.now() > this.deadlineAt) {
      this.abortIfExpired();
    }
  }

  private throwIfExpired(): void {
    this.abortIfExpired();
    this.controller.signal.throwIfAborted();
  }

  private shutdown(): Promise<PromiseSettledResult<void>[]> {
    this.shutdownPromise ??= Promise.allSettled([
      Promise.resolve().then(() => this.provider.shutdown({ timeoutMillis: this.remainingMs() })),
      Promise.resolve().then(() => this.exporter.shutdown()),
    ]);

    return this.shutdownPromise;
  }

  private async exportAndShutdown(): Promise<void> {
    const { signal } = this.controller;
    let exportFailure: Error | undefined;

    try {
      const { resourceMetrics, errors } = await this.reader.collect({ timeoutMillis: this.remainingMs() });
      this.throwIfExpired();
      if (errors.length > 0) {
        throw normalizeMetricError(errors[0], 'metrics_collection_failed');
      }
      if (resourceMetrics.scopeMetrics.length > 0) {
        this.phase = 'export';
        await exportCollectedMetrics(this.exporter, resourceMetrics, signal, () => this.expireIfLate());
        // The export result was accepted in time; an abort that already
        // happened still wins. forceFlush() after it is immediate.
        signal.throwIfAborted();
        this.phase = 'force_flush';
        await this.exporter.forceFlush();
        this.expireIfLate();
        signal.throwIfAborted();
      }
    } catch (error) {
      exportFailure = withPhase(normalizeMetricError(error, 'metrics_export_failed'), this.phase);
      this.failure ??= exportFailure;
    }

    this.phase = 'shutdown';
    const results = await this.shutdown();
    // The first real failure is reported as is. Otherwise cleanup that ends
    // strictly after the deadline is a timeout, as for the export result.
    if (exportFailure !== undefined) {
      throw exportFailure;
    }
    this.expireIfLate();
    signal.throwIfAborted();
    for (const result of results) {
      if (result.status === 'rejected') {
        throw withPhase(normalizeMetricError(result.reason, 'metrics_shutdown_failed'), 'shutdown');
      }
    }
  }
}

function timeoutError(phase: MetricsFlushPhase): Error {
  return Object.assign(new Error('Metrics flush timed out'), { code: 'metrics_export_timeout', phase });
}

// The phase that ran out of budget or failed is safe to log and tells a
// delivered export with slow cleanup apart from one that never completed.
function withPhase(error: Error, phase: MetricsFlushPhase): Error {
  return 'phase' in error ? error : Object.assign(error, { phase });
}

function normalizeMetricError(error: unknown, code: string): Error {
  if (error instanceof Error) {
    return error;
  }

  return Object.assign(new Error(code), { code });
}

function exportCollectedMetrics(
  exporter: PushMetricExporter,
  resourceMetrics: ResourceMetrics,
  signal: AbortSignal,
  beforeResult: () => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let completed = false;
    function finish(error?: Error): void {
      if (completed) {
        return;
      }
      completed = true;
      signal.removeEventListener('abort', onAbort);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    }
    function onAbort(): void {
      finish(normalizeMetricError(signal.reason, 'metrics_export_timeout'));
    }
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      signal.throwIfAborted();
      exporter.export(resourceMetrics, result => {
        beforeResult();
        if (signal.aborted) {
          onAbort();

          return;
        }
        finish(
          result.code === ExportResultCode.SUCCESS
            ? undefined
            : (result.error ?? Object.assign(new Error('Metric export failed'), { code: 'metrics_export_failed' })),
        );
      });
    } catch (error) {
      finish(normalizeMetricError(error, 'metrics_export_failed'));
    }
  });
}

// A custom agent replaces the SDK's own agent factory, which reads the OTLP CA
// and client certificate from the environment. Read them the same way: the
// metrics-specific variable wins, an unreadable file is ignored as in the SDK.
function otlpFileFromEnv(name: 'CERTIFICATE' | 'CLIENT_CERTIFICATE' | 'CLIENT_KEY'): Buffer | undefined {
  const path = [`OTEL_EXPORTER_OTLP_METRICS_${name}`, `OTEL_EXPORTER_OTLP_${name}`]
    .map(key => process.env[key])
    .find(value => value !== undefined && value.trim() !== '');
  if (path === undefined) {
    return undefined;
  }
  try {
    return readFileSync(resolve(process.cwd(), path));
  } catch {
    return undefined;
  }
}

export function otlpTlsOptionsFromEnv(): { ca?: Buffer; cert?: Buffer; key?: Buffer } {
  const options = {
    ca: otlpFileFromEnv('CERTIFICATE'),
    cert: otlpFileFromEnv('CLIENT_CERTIFICATE'),
    key: otlpFileFromEnv('CLIENT_KEY'),
  };

  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

// Runs when the transport is created, before the flush budget starts. The SDK
// timeout is the whole budget; the shared deadline above ends the export first.
function createOtelExporter(
  options: MetricsTransportOptions,
  signal: AbortSignal,
  beforeConnect: BeforeConnect,
): PushMetricExporter {
  const tls = otlpTlsOptionsFromEnv();

  return new OTLPMetricExporter({
    url: options.endpoint,
    headers: options.headers,
    timeoutMillis: options.timeoutMs,
    temporalityPreference: AggregationTemporality.CUMULATIVE,
    httpAgentOptions: protocol => createMetricsAgent(protocol, signal, tls, beforeConnect),
  });
}

export function createOtelTransport(
  options: MetricsTransportOptions,
  exporterFactory: MetricsExporterFactory = createOtelExporter,
): MetricsTransport {
  // Reject a malformed endpoint with a stable code, so misconfiguration
  // surfaces as monium_metrics_init_error before any exporter exists.
  if (!URL.canParse(options.endpoint)) {
    throw Object.assign(new Error('Invalid metrics endpoint'), { code: 'metrics_endpoint_invalid' });
  }
  const reader = new OneShotMetricReader({
    // An explicit zero is a real queue-health sample, not missing telemetry.
    aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE,
  });
  const provider = new MeterProvider({ readers: [reader] });

  return new OtelMetricsTransport(
    provider,
    reader,
    exporterFactory,
    provider.getMeter(METER_NAME, METER_VERSION),
    options,
  );
}
