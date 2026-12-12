import type { QueueLike } from '../env';
import type { LogRow, LogSink } from '../ports';

export class QueueSink implements LogSink {
  constructor(private readonly q: QueueLike) {}
  write(row: LogRow): Promise<void> {
    return this.q.send(row);
  }
}

/** Sem fila configurada (dev local): JSON por linha no stdout. */
export class ConsoleSink implements LogSink {
  write(row: LogRow): Promise<void> {
    console.log(JSON.stringify(row));
    return Promise.resolve();
  }
}
