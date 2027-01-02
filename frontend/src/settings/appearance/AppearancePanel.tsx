import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5GlassIcon, H5ThemeIcon } from "@h5/settings/config_center/preferences/H5AppearancePreview";
import { Card, Radio } from "antd";
import { themeOptions } from "@/app/themeOptions";
import { useTheme } from "@/shared/state/theme";
import { SystemBrandingPanel } from "./SystemBrandingPanel";
import { ThemePreview } from "./ThemePreview";
import { GlassControl } from "./GlassControl";
import "./AppearancePanel.css";

const localScope = <span className="appearance-scope">仅当前浏览器</span>;

export function AppearancePanel() {
  const mobile = useH5Viewport();
  const { mode, setMode } = useTheme();
  return (
    <div className={mobile ? "ui-stack h5-appearance" : "ui-stack"}>
      <h2 className="ui-card-heading">外观</h2>
      <SystemBrandingPanel mobile={mobile} />
      <Card className="glass settings-record-card ui-list-card--summary" extra={localScope}
        title={<h3 className="ui-card-heading">{mobile && <H5ThemeIcon />}界面主题</h3>}>
        <div className="theme-options-frame" role="radiogroup" aria-label="界面主题">
          <Radio.Group name="appearance-theme" className="theme-options" value={mode} onChange={event => setMode(event.target.value)}>
            {themeOptions.map(({ value, label }) => (
              <Radio key={value} value={value}>
                <ThemePreview mode={value} />
                <span className={mobile ? "h5-theme-label" : undefined}>{label}</span>
              </Radio>
            ))}
          </Radio.Group>
        </div>
      </Card>
      <Card className="glass settings-record-card ui-list-card--summary" extra={localScope}
        title={<h3 className="ui-card-heading">{mobile && <H5GlassIcon />}玻璃材质透明度</h3>}>
        <GlassControl mobile={mobile} />
      </Card>
    </div>
  );
}
