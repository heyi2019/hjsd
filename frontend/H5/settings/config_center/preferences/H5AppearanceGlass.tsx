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

export function H5AppearanceGlass() {
  const { alpha, setAlpha, reduced } = useGlass();
  const index = Math.round((alpha - GLASS_MIN) / GLASS_STEP);
  return <>
    {!reduced && <div className="h5-glass-comparison" role="img" aria-label="清透、默认和厚实三种玻璃效果对比" data-lake="evening">
      <i /><i /><i />
    </div>}
    <Slider min={0} max={100} step={null} marks={marks} value={levels[index].position}
      onChange={position => setAlpha(alphaAt(position))}
      tooltip={{ formatter: alphaAt }}
      ariaLabelForHandle="玻璃材质透明度"
      ariaValueTextFormatterForHandle={position => String(alphaAt(position))} />
  </>;
}
