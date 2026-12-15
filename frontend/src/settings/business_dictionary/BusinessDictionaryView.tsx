import { Descriptions, Typography } from "antd";
import { createContext, useContext, useRef, type ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { BusinessDictionaryId } from "./businessDictionaryData";

const DictionaryTextContext = createContext<Record<string, string>>({});

function DictionaryText({ id }: { id: BusinessDictionaryId }) {
  return <>{useContext(DictionaryTextContext)[id]}</>;
}

/** 二级条目行：一级条目占多行，每行「加粗名称 + 说明」，不用卡片。 */
function EntryLine({ name, descId }: { name: string; descId: BusinessDictionaryId }) {
  return (
    <div className="business-dictionary__entry">
      <span className="business-dictionary__entry-name"><strong>{name}</strong>：</span>
      <span className="business-dictionary__entry-desc"><DictionaryText id={descId} /></span>
    </div>
  );
}

function ActionLine({ category, action, descId, mergeCategory = true, categoryDesc }: { category: string; action: string; descId: BusinessDictionaryId; mergeCategory?: boolean; categoryDesc?: string }) {
  const className = [
    "business-dictionary__action-line",
    mergeCategory ? "business-dictionary__action-line--merged" : "",
    category ? "business-dictionary__action-line--category-start" : "",
  ].filter(Boolean).join(" ");
  return (
    <div className={className}>
      <span className={`business-dictionary__tertiary${category ? "" : " business-dictionary__tertiary--empty"}`}>
        {category ? (
          <>
            <strong className="business-dictionary__category-name">{category}</strong>
            {categoryDesc ? <span className="business-dictionary__category-desc">{categoryDesc}</span> : null}
          </>
        ) : null}
      </span>
      <span className="business-dictionary__action-detail"><strong>{action}</strong>：<DictionaryText id={descId} /></span>
    </div>
  );
}

function EntryGroup({ title, children, stacked = false }: { title: string; children: ReactNode; stacked?: boolean }) {
  return (
    <section className={stacked ? "business-dictionary__group business-dictionary__group--stacked" : "business-dictionary__group"}>
      <div className="business-dictionary__group-label"><Typography.Text strong>{title}</Typography.Text></div>
      <div className="business-dictionary__group-body">{children}</div>
    </section>
  );
}

export function BusinessDictionaryView({ text }: { text: Record<string, string> }) {
  const mobile = useH5Viewport();
  const contents = useRef<HTMLDivElement>(null);
  const chapters = ["基础信息", "业务动作", "状态机", "返点规则", "分润规则", "取消模型", "入库规则"];
  return (
      <DictionaryTextContext.Provider value={text}>
      <Typography.Paragraph type="secondary"><DictionaryText id="intro" /></Typography.Paragraph>
      <div className="dictionary-layout">
      {!mobile && <nav aria-label="业务字典目录">{chapters.map((chapter, index) =>
        <button type="button" key={chapter} onClick={() => {
          contents.current?.querySelectorAll(".ant-descriptions-row")[index === 0 ? 0 : index + 4]?.scrollIntoView({ block: "start" });
        }}><span aria-hidden>{String(index + 1).padStart(2, "0")}</span>{chapter}</button>
      )}</nav>}
      <div ref={contents}>
      <Descriptions
        bordered
        size="small"
        column={1}
        className={mobile ? "business-dictionary__descriptions--vertical" : undefined}
        layout={mobile ? "vertical" : "horizontal"}
        styles={mobile ? undefined : { label: { width: 96 } }}
      >
        <Descriptions.Item label="业务模式">
          <EntryLine name="自营" descId="business_mode.self" />
          <EntryLine name="分销" descId="business_mode.distribution" />
        </Descriptions.Item>
        <Descriptions.Item label="业务类型">
          <EntryLine name="回收" descId="business_type.recovery" />
          <EntryLine name="提号" descId="business_type.pickup" />
          <EntryLine name="代挂" descId="business_type.consignment" />
        </Descriptions.Item>
        <Descriptions.Item label="产品"><DictionaryText id="product.description" /></Descriptions.Item>
        <Descriptions.Item label="产品类型"><DictionaryText id="product.type" /></Descriptions.Item>
        <Descriptions.Item label="增值服务">
          <EntryLine
            name="分期服务"
            descId="service.installment"
          />
        </Descriptions.Item>
        <Descriptions.Item label="业务动作">
          <Typography.Paragraph type="secondary"><DictionaryText id="action.intro" /></Typography.Paragraph>
          <div className="business-dictionary__action-table">
          <EntryGroup title="账号流转" stacked>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>账号入库</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="account_flow.inbound" /></span>
            </div>
            <ActionLine category="买号交付" action="账号交付" descId="account_flow.purchase_delivery" />
            <ActionLine category="账号运营" action="平台上架" descId="account_flow.list" />
            <ActionLine category="" action="平台下架" descId="account_flow.unlist_platform" mergeCategory />
            <ActionLine category="" action="系统下架" descId="account_flow.unlist_system" mergeCategory />
            <ActionLine category="" action="描述" descId="account_flow.description" mergeCategory />
            <ActionLine category="" action="作图" descId="account_flow.images" mergeCategory />
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>账号出库</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="account_flow.outbound" /></span>
            </div>
            <ActionLine category="卖号交付" action="账号交付" descId="account_flow.sale_delivery" />
          </EntryGroup>
          <EntryGroup title="资金动作">
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>收入</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="cashflow.income" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>支出</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="cashflow.expense" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>资金划转</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="cashflow.transfer" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>押金管理</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="cashflow.deposit" /></span>
            </div>
          </EntryGroup>
          <EntryGroup title="账务动作">
            <ActionLine category="过账" action="业务事实过账" descId="accounting.posting" />
            <ActionLine category="分期结算" action="按期收款结算" descId="accounting.installment_settlement" />
            <ActionLine category="对账与核销" action="业务与资金匹配" descId="accounting.reconciliation" />
          </EntryGroup>
          </div>
        </Descriptions.Item>
        <Descriptions.Item label="状态机">
          <Typography.Paragraph type="secondary"><DictionaryText id="status.intro" /></Typography.Paragraph>
          <div className="business-dictionary__action-table">
          <EntryGroup title="订单流程（内部）">
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>订单处理中</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="order_status.active" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>分期还款中</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="order_status.installment" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已完成</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="order_status.completed" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已取消</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="order_status.cancelled" /></span>
            </div>
          </EntryGroup>
          <EntryGroup title="账号状态机">
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>在库</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="account_status.stock" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已售</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="account_status.sold" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已取消</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="account_status.cancelled" /></span>
            </div>
          </EntryGroup>
          <EntryGroup title="分期状态机">
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>待启还</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.pending" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>还款中</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.active" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>逾期</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.overdue" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已结清</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.settled" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已交付</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.delivered" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已违约</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.defaulted" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已结案</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.closed" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>已取消</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="installment_status.cancelled" /></span>
            </div>
          </EntryGroup>
          <EntryGroup title="库存状态">
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>入库</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="stock_status.inbound" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>在库</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="stock_status.in_stock" /></span>
            </div>
            <div className="business-dictionary__action-line business-dictionary__action-line--category-start">
              <span className="business-dictionary__tertiary"><strong>出库</strong></span>
              <span className="business-dictionary__action-detail"><DictionaryText id="stock_status.outbound" /></span>
            </div>
          </EntryGroup>
          </div>
        </Descriptions.Item>
        <Descriptions.Item label="返点规则">
          <EntryLine
            name="买号返点"
            descId="rebate.buy"
          />
          <EntryLine
            name="卖号返点"
            descId="rebate.sell"
          />
        </Descriptions.Item>
        <Descriptions.Item label="分润规则">
          <EntryLine
            name="适用时间"
            descId="allocation.applicable"
          />
          <EntryLine
            name="盈利规则1 / 亏损规则1"
            descId="allocation.rule1"
          />
          <EntryLine
            name="盈利规则2 / 亏损规则2"
            descId="allocation.rule2"
          />
        </Descriptions.Item>
        <Descriptions.Item label="取消模型">
          <EntryLine
            name="取消原则"
            descId="cancel.principle"
          />
          <EntryLine
            name="回收/提号未售出"
            descId="cancel.unsold_purchase"
          />
          <EntryLine
            name="代挂未售出"
            descId="cancel.unsold_consignment"
          />
          <EntryLine
            name="已售出"
            descId="cancel.sold"
          />
          <EntryLine
            name="全额与部分"
            descId="cancel.partial"
          />
        </Descriptions.Item>
        <Descriptions.Item label="入库规则">
          <EntryLine name="首次入库" descId="inventory.first" />
          <EntryLine name="未售出重复账号" descId="inventory.unsold_duplicate" />
          <EntryLine name="已售出账号回流" descId="inventory.returned" />
          <EntryLine name="取消记录" descId="inventory.cancelled" />
        </Descriptions.Item>
      </Descriptions>
      </div></div>
      </DictionaryTextContext.Provider>
  );
}
