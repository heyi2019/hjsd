export type TestJob = [name: string, args: string[], timeout: number];
export type TestRunner = (
  name: string,
  args: string[],
  timeout: number,
  options: { buffered?: boolean },
) => Promise<void>;

export declare const runParallelJobs: (
  jobs: TestJob[],
  run: TestRunner,
) => Promise<Array<{ name: string; error: unknown }>>;

export declare function watchTestProgress(
  idleMs: number,
  expire: (reason: string, ms: number) => void,
  singleWorkerFast?: boolean,
): { output(text: string): void; stop(): void };
