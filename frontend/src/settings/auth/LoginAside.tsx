import { AppstoreOutlined, FileTextOutlined, WalletOutlined } from "@ant-design/icons";
import { useBranding } from "@/shared/state/branding";
import { BrandMark } from "@/shared/ui/TopbarBrand";

export function LoginAside({ primaryHeading = true, scene = false }: { primaryHeading?: boolean; scene?: boolean }) {
  const { name, shortName, isDefaultName } = useBranding();
  return (
    <section className="login-aside" aria-label="产品介绍">
      <div className="login-aside__topline">
        <BrandMark className="login-brand-mark" />
        <span className="login-aside__brand" title={name}>{shortName}{isDefaultName && <> <small>ERP</small></>}</span>
      </div>
      <div className="login-aside__content">
        {!scene && <p className="login-kicker">{shortName} · 业务工作台</p>}
        {scene ? <p className="login-aside__headline">让经营更清晰。</p> : primaryHeading
          ? <h1 className="login-aside__headline">让经营更清晰，<br /><em>让每一步更从容。</em></h1>
          : <p className="login-aside__headline">让经营更清晰，<br /><em>让每一步更从容。</em></p>}
        <p className="login-aside__copy">{scene ? "从库存、订单到资金，在一个工作台有序流转。" : "从库存、订单到资金，让日常业务在一个工作台有序流转。"}</p>
        {!scene && <div className="login-overview" aria-label="工作台功能">
          <div className="login-overview__heading"><span>一个工作台，连接日常业务</span><span>WORKSPACE</span></div>
          <div className="login-overview__items">
            <div><span className="login-overview__icon"><AppstoreOutlined /></span><strong>库存管理</strong><small>掌握在库情况</small></div>
            <div><span className="login-overview__icon"><FileTextOutlined /></span><strong>订单跟进</strong><small>记录业务进展</small></div>
            <div><span className="login-overview__icon"><WalletOutlined /></span><strong>资金明细</strong><small>查看收支流水</small></div>
          </div>
        </div>}
      </div>
      {scene ? <div className="login-aside__capabilities">库存管理<span />订单跟进<span />资金明细</div> : <div className="login-aside__footer">
        <span>{name}</span><i /><span>让业务井然有序</span>
      </div>}
    </section>
  );
}
