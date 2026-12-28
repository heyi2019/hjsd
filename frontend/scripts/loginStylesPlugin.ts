import type { Plugin } from "vite";

// 只提取登录首屏使用的浅色组件。主题或组件键不匹配时，由 Ant Design 正常生成样式。
async function loginStyles() {
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createCache, extractStyle, StyleProvider } = await import("@ant-design/cssinjs");
  const { App, Button, Card, ConfigProvider, Form, Input } = await import("antd");
  const { buildTheme } = await import("../src/shared/state/antdTheme");
  const cache = createCache();
  const form = h(Form, { layout: "vertical" },
    h(Form.Item, { label: "用户名" }, h(Input)),
    h(Form.Item, { label: "密码" }, h(Input.Password)),
    h(Button, { type: "primary" }, "登录"),
  );
  renderToStaticMarkup(h(StyleProvider, { cache },
    h(ConfigProvider, { theme: buildTheme("light"), button: { autoInsertSpace: false } },
      h(App, null, h(Card, null, form))),
  ));
  return extractStyle(cache, { plain: true });
}

export function loginStylesPlugin(): Plugin {
  let asset: string;
  return {
    name: "login-antd-styles",
    apply: "build",
    async buildStart() {
      asset = this.emitFile({ type: "asset", name: "login-antd.css", source: await loginStyles() });
    },
    generateBundle() {
      asset = this.getFileName(asset);
    },
    // 将占位节点放在应用样式之前。启动脚本只在需要登录时填入 href。
    transformIndexHtml(html) {
      if (!html.includes('id="boot-fallback"')) return html;
      return html.replace("</title>", `</title>\n    <link id="login-styles" rel="stylesheet" data-src="/${asset}">`);
    },
  };
}
