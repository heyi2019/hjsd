import { Checkbox, Input, Space, Typography } from "antd";
import { useMemo, type RefObject } from "react";
import { FormField, HelpHint, PermissionButton, Select } from "@/shared/ui";
import type { GameCatalog } from "./useGameCatalog";
import type { useGameCatalogEditor } from "./useGameCatalogEditor";

export const labels = { hero: "英雄", skin: "皮肤", item: "道具", term: "行业术语" };

export function GameCatalogEditor({ catalog, state, mobile, game, editor, canPrioritize, detailTrigger, setSuggest, requestSave, cancel }: {
  catalog: GameCatalog; state: ReturnType<typeof useGameCatalogEditor>; mobile: boolean;
  game: { is_active: boolean }; editor: RefObject<HTMLDivElement>; canPrioritize: boolean;
  detailTrigger: (id: string) => string | undefined; setSuggest: (open: boolean) => void;
  requestSave: () => void; cancel: () => void;
}) {
  const { kind, heroOptions, inactiveHeroes } = catalog;
  const {
    adding, editing, name, setName, aliases, setAliases, rarity, setRarity, grade, setGrade,
    active, setActive, heroQuery, setHeroQuery, hero, setHero, saving,
    unavailable, actionsDisabled, drafting, editorOpen
  } = state;
  const heroLimit = 50;
  const largeHeroList = heroOptions.length > 100;
  const matchingHeroes = useMemo(() => {
    if (!largeHeroList) return heroOptions;
    const word = heroQuery.trim().toLowerCase();
    return word ? heroOptions.filter(option => option.label.toLowerCase().includes(word)) : heroOptions;
  }, [heroOptions, heroQuery, largeHeroList]);
  const visibleHeroes = largeHeroList ? matchingHeroes.slice(0, heroLimit) : matchingHeroes;
  const selectedHero = hero == null ? undefined : heroOptions.find(option => option.value === hero);
  const owner = kind === "skin" && <Select showSearch optionFilterProp="label" placeholder="所属英雄" aria-label="所属英雄"
    className="game-catalog__hero" disabled={saving} value={hero} onChange={setHero}
    filterOption={largeHeroList ? false : undefined}
    searchValue={largeHeroList ? heroQuery : undefined} onSearch={largeHeroList ? setHeroQuery : undefined}
    onOpenChange={open => { if (!open) setHeroQuery(""); }}
    options={selectedHero && !heroQuery && !visibleHeroes.some(option => option.value === hero)
      ? [selectedHero, ...visibleHeroes] : visibleHeroes}
    popupRender={matchingHeroes.length > heroLimit && largeHeroList
      ? menu => <>{menu}<Typography.Text type="secondary">输入英雄名称可查看更多结果</Typography.Text></>
      : undefined} />;
  const titleField = <Input aria-label="标准名称" placeholder={kind === "term" ? "标准词，如全皮肤" : labels[kind] + "名称"} value={name} disabled={saving}
    maxLength={100} onChange={e => setName(e.target.value)} />;
  const aliasField = <Input aria-label={kind === "term" ? "别名" : "简称"} placeholder={kind === "term" ? "别名，如全皮、满皮" : "多个简称用逗号分隔"} value={aliases} disabled={saving}
    onChange={e => setAliases(e.target.value)} />;
  const rarityField = <Input aria-label="稀有属性" placeholder="稀有属性，如限定" value={rarity} disabled={saving}
    maxLength={50} onChange={e => setRarity(e.target.value)} />;
  const gradeField = <Input aria-label="价值等级" placeholder="价值等级，如 S 级" value={grade} disabled={saving}
    maxLength={30} onChange={e => setGrade(e.target.value)} />;
  const enabled = <Checkbox disabled={saving} checked={active} onChange={e => setActive(e.target.checked)}>启用</Checkbox>;
  const actions = <>
    <PermissionButton permission="order-type.manage" type="primary" loading={saving}
      disabled={unavailable || !name.trim() || (kind === "skin" && !hero)} onClick={requestSave}>
      {editing ? "保存修改" : "新增" + labels[kind]}
    </PermissionButton>
    {!editing && game.is_active && <PermissionButton permission="order-type.manage" id={detailTrigger("suggest")}
      disabled={actionsDisabled || !!name || !!aliases || !!rarity || !!grade || !active ||
        (kind === "skin" && (!hero || inactiveHeroes.has(hero)))}
      title={kind === "skin" ? "先选择所属英雄，再生成皮肤预览" : "预览当前类别的新资料或新别名"}
      onClick={() => setSuggest(true)}>AI 补充</PermissionButton>}
    {(drafting || (mobile && adding)) && <PermissionButton permission="order-type.manage" disabled={saving} onClick={cancel}>{mobile && !editing ? "取消" : "取消编辑"}</PermissionButton>}
  </>;
  const editorTitle = (editing ? "编辑" : "新增") + labels[kind];
  const hint = kind === "term" ? "行业术语仅在本游戏生效。多个别名可用逗号分隔，英雄、皮肤和道具的简称请在对应分类维护。"
    : `停用游戏或英雄后，所属资料暂停用于 AI。保存资料后可添加参考图${canPrioritize ? "，并设置皮肤品质和展示优先级" : ""}。`;
  return mobile ? editorOpen && <div ref={editor} className="game-catalog__editor">
        <h2 className="ui-card-heading"><HelpHint label={labels[kind]} text={editorTitle}>{hint}</HelpHint></h2>
        {owner && <label className="h5-settings-field">所属英雄{owner}</label>}
        <label className="h5-settings-field">{kind === "term" ? "标准词" : labels[kind] + "名称"}{titleField}</label>
        <label className="h5-settings-field">{kind === "term" ? "别名" : "简称"}{aliasField}</label>
        {kind !== "term" && <div className="game-catalog__attributes">
          <label className="h5-settings-field">稀有属性{rarityField}</label>
          <label className="h5-settings-field">价值等级{gradeField}</label>
        </div>}
        <Space wrap>{enabled}{actions}</Space>
      </div> : <div ref={editor} className="game-record-editor">
        <h2 className="ui-card-heading"><HelpHint label={labels[kind]} text={editorTitle}>{hint}</HelpHint></h2>
        <div className="form-cols-2">
          {owner && <FormField label="所属英雄" required>{owner}</FormField>}
          <FormField label={kind === "term" ? "标准词" : labels[kind] + "名称"} required>{titleField}</FormField>
          <FormField label={kind === "term" ? "别名" : "简称"}>{aliasField}</FormField>
          {kind !== "term" && <>
            <FormField label="稀有属性">{rarityField}</FormField>
            <FormField label="价值等级">{gradeField}</FormField>
          </>}
        </div>
        <div className="game-record-editor__actions">{enabled}<Space wrap>{actions}</Space></div>
      </div>;
}
