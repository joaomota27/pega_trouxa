async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await handleQueue(batch as unknown as QueueBatch, env, (m) => console.error('fila', m));
  },
