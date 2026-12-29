import { useConfigDraft } from "../useConfigDraft";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { scheduleEntry } from "@/shared/state/settingsEntryRead";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useFileReadSignal } from "@/shared/hooks/useFileReadSignal";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert, Card, Input, Space } from "antd";
import { PictureOutlined } from "@ant-design/icons";
import { workbenchApi } from "@/shared/api/workbench.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useDayImage } from "@/shared/hooks/useDayImage";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import {
  dayPeriodAt, dayPeriods, dayScheduleError, defaultDaySchedule, type DayImageChanges, type DayPeriod, type DaySchedule,
} from "@/shared/lib/daySchedule";
import { readImageDataUrl } from "@/shared/lib/readImageDataUrl";
import { announceDaySchedule } from "@/shared/state/daySchedule";
import { useSession } from "@/shared/state/session";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";
import "./WorkbenchSchedulePanel.css";

export function WorkbenchSchedulePanel() {
  const { can, dataOwnerKey } = useSession();
  return can("schedule.manage") ? <ScheduleSettings key={dataOwnerKey} /> : null;
}

const readSettings = () => scheduleEntry.read(workbenchApi.daySchedule);

function ScheduleSettings() {
  const { displayName, username } = useSession();
  const { data, loading, error, reload } = useSettingsResource(readSettings);
  const [saved, setSaved] = useState<DaySchedule>();
  const [draft, setDraft] = useState<DaySchedule>();
  const [images, setImages] = useState<DayImageChanges>({});
  const baseline = saved ?? data;
  const schedule = draft ?? baseline;
  const write = useAsyncAction();
  const upload = useAsyncAction();
  const actions = useRef<HTMLDivElement>(null);
  const beginRead = useFileReadSignal(baseline);
  const session = useRequestSession(baseline);
  const busy = write.pending || upload.pending;
  const conflict = write.error?.code === "VERSION_CONFLICT";
  useLayoutEffect(() => {
    // 错误条展开后，窄屏仍能看到重试所需的操作。
    if (write.error || upload.error) actions.current?.scrollIntoView?.({ block: "nearest" });
  }, [write.error, upload.error]);
  const reset = (defaults = false) => {
    if (!baseline || busy) return;
    write.clearError();
    upload.clearError();
    // 重置只改变文字、时间和图片操作。原图片摘要由后台校验，在提交前保留。
    const next = { ...baseline };
    if (defaults) {
      for (const { id } of dayPeriods) next[id] = { ...baseline[id], ...defaultDaySchedule[id] };
    }
    setDraft(defaults ? next : undefined);
    setImages(defaults ? Object.fromEntries(dayPeriods.filter(({ id }) => baseline[id].image).map(({ id }) => [id, null])) : {});
  };
  const refresh = () => {
    reset();
    setSaved(undefined);
    void reload();
  };
  const replace = (id: DayPeriod, file: File) => {
    if (busy) return;
    const token = session.start();
    void upload.run(async () => {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("请选择 JPG、PNG 或 WebP 图片");
      if (!file.size || file.size > 5 * 1024 * 1024) throw new Error("图片不能为空，单张不能超过 5 MB");
      const signal = beginRead();
      const url = await readImageDataUrl(file, signal).catch(error => {
        if (!signal.aborted) throw error;
      });
      if (url === undefined || !session.isCurrent(token)) return;
      const next = { ...images, [id]: url };
      // 代理请求体上限 20 MiB，另留空间给时段和版本信息。
      if (Object.values(next).reduce((total, image) => total + (image?.length ?? 0), 0) > 19 * 1024 * 1024) {
        throw new Error("本次图片总量过大，请先保存已选图片，再分批替换");
      }
      setImages(next);
    });
  };
  const issue = schedule ? dayScheduleError(schedule) : undefined;
  const guard = useConfigDraft("欢迎语与背景");
  const changedPeriods = dayPeriods.filter(({ id }) => id in images ||
    schedule?.[id].start !== baseline?.[id].start || schedule?.[id].greeting !== baseline?.[id].greeting);
  const changed = changedPeriods.length > 0;
  useLayoutEffect(() => { guard.setDirty(changed); }, [changed, guard.setDirty]);
  const save = () => {
    if (!baseline || !schedule || busy || loading || error || issue || conflict || !changed) return;
    void write.run(async () => {
      const token = session.start();
      const changes = Object.fromEntries(Object.entries(images).map(([key, url]) => [key, url?.split(",")[1] ?? null]));
      const next = await workbenchApi.saveDaySchedule(schedule, baseline, changes);
      if (!session.isCurrent(token)) return;
      announceDaySchedule(next);
      setSaved(next);
      setDraft(undefined);
      setImages({});
      upload.clearError();
      appMessage.success("已为所有账号保存欢迎语与背景");
    });
  };
  return <Card className="glass workbench-schedule-panel" loading={loading && !baseline}
    title={<h3 className="ui-card-heading"><HelpHint label="欢迎语与背景" text="欢迎语与背景">已保存的背景会显示在登录页和系统顶栏，登录后的深色模式会自动调暗。欢迎语显示在工作台。</HelpHint></h3>}>
    <ConfirmDialog {...guard.confirm} title="放弃欢迎语与背景修改？" description="未保存的时段、欢迎语和图片修改将丢失。" danger okText="放弃修改" cancelText="继续编辑" />
    <ErrorBanner error={error} onRetry={() => guard.proceed(refresh)} retrying={loading} />
    {schedule && baseline && <>
      <p className="workbench-schedule-intro">点选时段换图。{changed && <span role="status">待保存：{changedPeriods.map(period => period.label).join("、")}。保存后对所有账号生效。</span>}</p>
      <ScheduleEditor schedule={schedule} images={images} name={displayName?.trim() || username} issue={issue}
        busy={busy || loading} reading={upload.pending} onChange={setDraft} onUpload={replace}
        onRestore={id => {
          const next = { ...images };
          if (baseline[id].image) next[id] = null;
          else delete next[id];
          setImages(next);
          upload.clearError();
        }} />
      {issue && <Alert type="error" message={issue.message} showIcon />}
      <ErrorBanner error={upload.error} />
      <ErrorBanner error={write.error} onRetry={conflict ? () => guard.proceed(refresh) : undefined} retrying={loading} />
      <div ref={actions} className="workbench-schedule-actions">
        <PermissionButton permission="schedule.manage" disabled={busy || loading} onClick={() => reset(true)}>恢复默认</PermissionButton>
        <Space>
          <PermissionButton permission="schedule.manage" disabled={busy || loading} onClick={conflict ? refresh : () => reset()}>取消</PermissionButton>
          <PermissionButton permission="schedule.manage" type="primary" aria-label="保存设置" aria-busy={write.pending}
            loading={write.pending} onClick={save}
            disabled={!changed || !!issue || !!error || conflict || upload.pending || loading}>保存设置</PermissionButton>
        </Space>
      </div>
    </>}
  </Card>;
}

function ScheduleEditor({ schedule, images, name, issue, busy, reading, onChange, onUpload, onRestore }: {
  schedule: DaySchedule;
  images: DayImageChanges;
  name: string;
  issue: ReturnType<typeof dayScheduleError>;
  busy: boolean;
  reading: boolean;
  onChange: (schedule: DaySchedule) => void;
  onUpload: (id: DayPeriod, file: File) => void;
  onRestore: (id: DayPeriod) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [selected, select] = useState(() => dayPeriodAt(schedule, new Date()));
  const index = dayPeriods.findIndex(({ id }) => id === selected);
  const next = dayPeriods[(index + 1) % dayPeriods.length];
  const preview = schedule[selected];
  const picked = images[selected];
  const digest = picked === undefined ? preview.image : undefined;
  const stored = useDayImage(selected, digest);
  const url = picked ?? stored?.url;
  const scene = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const style = scene.current?.style;
    if (url) style?.setProperty("--day-scene-image", `url("${url}")`);
    else style?.removeProperty("--day-scene-image");
  }, [url]);
  const change = (id: DayPeriod, patch: Partial<DaySchedule[DayPeriod]>) => {
    select(id);
    onChange({ ...schedule, [id]: { ...schedule[id], ...patch } });
  };
  return <div className="workbench-schedule">
    <div className="workbench-schedule-art">
      <div ref={scene} className="workbench-schedule-preview" data-lake={selected}>
        <span>{preview.start || "--:--"} – {index === dayPeriods.length - 1 && "次日 "}{schedule[next.id].start || "--:--"}</span>
        <strong>{preview.greeting.trim() || "欢迎语"}，{name}</strong>
      </div>
      <div className="workbench-schedule-image-actions">
        <strong>{dayPeriods[index].label}背景</strong>
        <input hidden type="file" ref={input} accept="image/jpeg,image/png,image/webp"
          aria-label={`替换${dayPeriods[index].label}背景`} disabled={busy} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onUpload(selected, file);
          }} />
        <PermissionButton permission="schedule.manage" icon={<PictureOutlined />} onClick={() => input.current?.click()} loading={reading} disabled={busy}>替换图片</PermissionButton>
        <PermissionButton permission="schedule.manage" type="link" disabled={busy || (!picked && !digest)} onClick={() => onRestore(selected)}>恢复原图</PermissionButton>
      </div>
      <p>{stored && !stored.url ? "自定义图片暂时无法加载，当前显示默认图。" : "建议横图 3∶1，居中裁剪。支持 JPG、PNG、WebP，单张不超过 5 MB。"}</p>
    </div>
    <div className="workbench-schedule-fields">
      <div className="workbench-schedule-row workbench-schedule-labels" aria-hidden>
        <span>时段</span><span>开始时间</span><span>欢迎语</span>
      </div>
      {dayPeriods.map(({ id, label }) => {
        const invalid = issue?.id === id && issue.field;
        return <div className="workbench-schedule-row" key={id}>
          <button type="button" disabled={busy} onClick={() => select(id)} aria-pressed={selected === id} aria-label={`预览${label}`}>
            {(images[id] === undefined ? schedule[id].image : images[id])
              ? <PictureOutlined aria-label="自定义背景" /> : <span data-lake={id} aria-hidden />}
            {label}
          </button>
          <Input type="time" aria-label={`${label}开始时间`} value={schedule[id].start} disabled={busy}
            status={invalid === "start" ? "error" : undefined} aria-invalid={invalid === "start"}
            onFocus={() => select(id)} onChange={event => change(id, { start: event.target.value })} />
          <Input aria-label={`${label}欢迎语`} value={schedule[id].greeting} disabled={busy}
            status={invalid === "greeting" ? "error" : undefined} aria-invalid={invalid === "greeting"}
            onFocus={() => select(id)} onChange={event => change(id, { greeting: event.target.value })} />
        </div>;
      })}
    </div>
  </div>;
}
