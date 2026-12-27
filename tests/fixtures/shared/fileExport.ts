import { act } from "@testing-library/react";
import { expect, vi } from "vitest";
import { currentDevUser, setDevUser } from "@/shared/api/client";
import { appMessage } from "@/shared/ui/appFeedback";
import * as downloads from "@/shared/api/download";

export async function verifyFileExport(run: () => Promise<unknown>, reply: (response: Promise<Blob>) => void) {
  const download = vi.spyOn(downloads, "downloadBlob").mockImplementation(() => {});
  const failure = vi.spyOn(appMessage, "error").mockImplementation(vi.fn());
  const original = currentDevUser();
  try {
    let finish!: (file: Blob) => void;
    reply(new Promise(resolve => { finish = resolve; }));
    await act(async () => {
      const task = run();
      setDevUser("other-user");
      setDevUser(original);
      finish(new Blob(["旧账号"]));
      await task;
    });
    expect(download).not.toHaveBeenCalled();
    reply(Promise.resolve(new Blob()));
    await act(async () => { await run(); });
    expect(download).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith("导出文件为空，请重试");
    reply(Promise.resolve(new Blob(["新文件"])));
    await act(async () => { await run(); });
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    setDevUser(original);
    failure.mockRestore();
    download.mockRestore();
  }
}
