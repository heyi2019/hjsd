/**
 * 外观设置。系统标识由管理员统一保存，主题和玻璃透明度仅在当前浏览器生效。
 */
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5AppearanceGlass } from "@h5/settings/config_center/preferences/H5AppearanceGlass";
import { H5GlassIcon, H5ThemeIcon, H5ThemePreview } from "@h5/settings/config_center/preferences/H5AppearancePreview";
import { Card, Radio, Slider, Typography } from "antd";
import {
  GLASS_DEFAULT,
  GLASS_MAX,
  GLASS_MIN,
  GLASS_STEP,
  useGlass,
} from "../shared/state/glass";
import { useTheme } from "../shared/state/theme";
import { SystemBrandingPanel } from "../settings/appearance/SystemBrandingPanel";
import { themeOptions } from "./themeOptions";

export function AppearancePanel() {
  const mobile = useH5Viewport();
  const { alpha, setAlpha, reduced } = useGlass();
  const { mode, setMode } = useTheme();

  return (
    <div className={mobile ? "ui-stack h5-appearance" : "ui-stack"}>
      <h2 className="ui-card-heading">外观</h2>
      <SystemBrandingPanel mobile={mobile} />
      <Card className="glass settings-record-card" title={<h3 className="ui-card-heading">{mobile && <H5ThemeIcon />}界面主题</h3>}>
        <div className="theme-options-frame" role="radiogroup" aria-label="界面主题">
          <Radio.Group className="theme-options" value={mode} onChange={(event) => setMode(event.target.value)}>
            {themeOptions.map(({ value, label }) => (
              <Radio key={value} value={value}>
                {mobile
                  ? <><H5ThemePreview mode={value} /><span className="h5-theme-label">{label}</span></>
                  : <><span aria-hidden className={`theme-preview theme-preview--${value}`} />{label}</>}
              </Radio>
            ))}
          </Radio.Group>
        </div>
      </Card>
      <Card className="glass settings-record-card" title={<h3 className="ui-card-heading">{mobile && <H5GlassIcon />}玻璃材质透明度</h3>}>
        <div className="ui-stack">
          {mobile ? <H5AppearanceGlass /> : <Slider
            min={GLASS_MIN}
            max={GLASS_MAX}
            step={GLASS_STEP}
            value={alpha}
            onChange={setAlpha}
            ariaLabelForHandle="玻璃材质透明度"
            marks={{ [GLASS_MIN]: "清透", [GLASS_DEFAULT]: "默认", [GLASS_MAX]: "厚实" }}
          />}
          {!mobile && <div className="glass-sample"><div className="glass">透明度预览 · {Math.round(alpha * 100)}%</div></div>}
          {reduced ? (
            <Typography.Text type="warning">
              系统已开启「降低透明度」或「增强对比度」，玻璃材质当前强制为不透明实底，
              本滑桿暂不产生视觉变化。关闭系统偏好后自动恢复。
            </Typography.Text>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
