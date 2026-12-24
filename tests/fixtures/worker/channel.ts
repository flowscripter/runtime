// Test-only message channel between the host and a plugin running in a Worker. Every message is
// structured-cloneable: live components stay on their own side and are addressed by handle.

export interface Port {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void;
}

/** Answers a call from the other side; an AsyncIterable result is streamed back one item per `next`. */
export type Handler = (
  target: string,
  handle: string | undefined,
  method: string,
  args: unknown[],
) => unknown;

export interface Channel {
  call(
    target: string,
    handle: string | undefined,
    method: string,
    args: unknown[],
  ): Promise<unknown>;
  iterate(
    target: string,
    handle: string | undefined,
    method: string,
    args: unknown[],
  ): AsyncIterable<unknown>;
  /** Fire and forget, for `void` methods. Delivered in order with calls and replies. */
  send(target: string, method: string, args: unknown[]): void;
}

type Message =
  | {
      type: "call";
      id: number;
      target: string;
      handle?: string;
      method: string;
      args: unknown[];
    }
  | { type: "next"; id: number; iterator: number }
  | { type: "send"; target: string; method: string; args: unknown[] }
  | { type: "reply"; id: number; value?: unknown; error?: string };

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" && value !== null && Symbol.asyncIterator in value
  );
}

export function connect(port: Port, handler: Handler): Channel {
  let nextId = 0;
  let nextIterator = 0;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  const iterators = new Map<number, AsyncIterator<unknown>>();

  const post = (message: Message) => port.postMessage(message);

  type Request =
    | Omit<Extract<Message, { type: "call" }>, "id">
    | Omit<Extract<Message, { type: "next" }>, "id">;

  const request = (message: Request) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      post({ ...message, id } as Message);
    });

  const answer = async (id: number, produce: () => Promise<unknown>) => {
    try {
      post({ type: "reply", id, value: await produce() });
    } catch (cause) {
      post({
        type: "reply",
        id,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };

  port.addEventListener("message", (event) => {
    const message = event.data as Message;
    switch (message.type) {
      case "call":
        void answer(message.id, async () => {
          const value = await handler(
            message.target,
            message.handle,
            message.method,
            message.args,
          );
          if (!isAsyncIterable(value)) return { value };
          const iterator = nextIterator++;
          iterators.set(iterator, value[Symbol.asyncIterator]());
          return { iterator };
        });
        break;
      case "next":
        void answer(message.id, async () => {
          const result = await iterators.get(message.iterator)!.next();
          if (result.done) iterators.delete(message.iterator);
          return result;
        });
        break;
      case "send":
        handler(message.target, undefined, message.method, message.args);
        break;
      case "reply": {
        const waiter = pending.get(message.id)!;
        pending.delete(message.id);
        if (message.error === undefined) waiter.resolve(message.value);
        else waiter.reject(new Error(message.error));
        break;
      }
    }
  });

  return {
    async call(target, handle, method, args) {
      const reply = (await request({
        type: "call",
        target,
        handle,
        method,
        args,
      })) as {
        value: unknown;
      };
      return reply.value;
    },
    async *iterate(target, handle, method, args) {
      const { iterator } = (await request({
        type: "call",
        target,
        handle,
        method,
        args,
      })) as {
        iterator: number;
      };
      while (true) {
        const result = (await request({
          type: "next",
          iterator,
        })) as IteratorResult<unknown>;
        if (result.done) return;
        yield result.value;
      }
    },
    send(target, method, args) {
      post({ type: "send", target, method, args });
    },
  };
}
