import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { Slider } from "antd";
import { GLASS_DEFAULT, GLASS_MAX, GLASS_MIN, GLASS_STEP, useGlass } from "@/shared/state/glass";

// 默认值左右各占半条轨道。按真实系数生成可选刻度，键盘和拖动都保持原步长。
const count = Math.round((GLASS_MAX - GLASS_MIN) / GLASS_STEP);
const levels = Array.from({ length: count + 1 }, (_, index) => {
  const alpha = Number((GLASS_MIN + index * GLASS_STEP).toFixed(6));
  const span = alpha < GLASS_DEFAULT ? GLASS_DEFAULT - GLASS_MIN : GLASS_MAX - GLASS_DEFAULT;
  const position = 50 + 50 * (alpha - GLASS_DEFAULT) / span;
  const label = alpha === GLASS_DEFAULT ? "默认" : index === 0 ? "清透" : index === count ? "厚实" : <span hidden />;
  return { alpha, position, label };
});
const marks = Object.fromEntries(levels.map(({ position, label }) => [position, label]));
const alphaAt = (position?: number) => levels.find(level => level.position === position)?.alpha ?? GLASS_DEFAULT;

const percent = (value: number) => Math.round(value * 100) + "%";
const formatPosition = (position?: number) => percent(alphaAt(position));

export function GlassControl({ mobile }: { mobile: boolean }) {
  const { alpha, setAlpha, reduced } = useGlass();
  const index = Math.round((alpha - GLASS_MIN) / GLASS_STEP);
  return <div className="ui-stack">
    <div className="appearance-glass-controls">
      <output aria-label="当前透明度">{percent(alpha)}</output>
      <LocalActionButton type="link" aria-label="恢复默认透明度" disabled={reduced || alpha === GLASS_DEFAULT}
        onView={() => setAlpha(GLASS_DEFAULT)}>恢复默认透明度</LocalActionButton>
    </div>
    {reduced ? <div className="appearance-warning" role="status">
      系统已开启「降低透明度」或「增强对比度」，玻璃材质强制为不透明实底。关闭该偏好后自动恢复。
    </div> : mobile ? <div className="h5-glass-comparison" role="img" aria-label={alpha === GLASS_DEFAULT ? "清透、默认和厚实三种玻璃效果对比" : "清透、当前和厚实三种玻璃效果对比"} data-lake="evening">
      <i /><i /><i />
    </div> : <div className="glass-sample"><div className="glass">透明度预览</div></div>}
    <Slider min={0} max={100} step={null} marks={marks} value={levels[index].position} disabled={reduced}
      onChange={position => setAlpha(alphaAt(position))} tooltip={{ formatter: formatPosition }}
      ariaLabelForHandle="玻璃材质透明度" ariaValueTextFormatterForHandle={formatPosition} />
  </div>;
}
