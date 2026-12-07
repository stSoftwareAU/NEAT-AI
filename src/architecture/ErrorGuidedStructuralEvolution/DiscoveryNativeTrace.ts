/** Trace the actual symbol invocation, including probes, controls and freeing. */
import { enterWorkerNativeCall } from "@workers/WorkerExecution.ts";

export function openTracedDiscoveryLibrary<
  S extends Deno.ForeignLibraryInterface,
>(
  path: string,
  definitions: S,
): Deno.DynamicLibrary<S> {
  const handle = Deno.dlopen(path, definitions);
  const symbols = new Proxy({ ...handle.symbols }, {
    get(target, name: string) {
      const operation = Reflect.get(target, name);
      if (typeof operation !== "function") return operation;
      return (...args: unknown[]) => {
        const leave = enterWorkerNativeCall(
          name,
          !("nonblocking" in definitions[name] &&
            definitions[name].nonblocking === true),
        );
        try {
          const result = Reflect.apply(operation, undefined, args);
          if (result instanceof Promise) return result.finally(leave);
          leave();
          return result;
        } catch (error) {
          leave();
          throw error;
        }
      };
    },
  });
  return { symbols, close: () => handle.close() };
}
