import { stripVTControlCharacters } from "node:util";

/** 在不改变失败收集语义的前提下并行执行彼此独立的测试层。 */
export const runParallelJobs = async (jobs, run) => {
  const results = await Promise.allSettled(
    jobs.map(([name, args, timeout]) => run(name, args, timeout, { buffered: true })),
  );

  return results.flatMap((result, index) => {
    if (result.status === "fulfilled") return [];
    return [{ name: jobs[index][0], error: result.reason }];
  });
};

// 只认 Vitest dot 报告器的用例进度。普通日志不能续期，持续出结果也有总时限。
export function watchTestProgress(idleMs, expire, singleWorkerFast = false) {
  // 预热 fast 从双 worker 收敛到单 worker，只调整整层上限，停滞检测不变。
  const limitMs = idleMs * (singleWorkerFast ? 6 : 3);
  let stopped = false;
  const idle = setTimeout(() => finish("无进展", idleMs), idleMs);
  const limit = setTimeout(() => finish("总时长", limitMs), limitMs);
  function stop() {
    stopped = true;
    clearTimeout(idle);
    clearTimeout(limit);
  }
  function finish(reason, ms) {
    stop();
    expire(reason, ms);
  }
  return {
    output(text) {
      if (!stopped && /^·+$/m.test(stripVTControlCharacters(text))) idle.refresh();
    },
    stop,
  };
}
