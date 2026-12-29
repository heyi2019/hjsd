import ts from "typescript";

// 使用键盘事件真实的字段类型。另测普通按键，排除无条件调用和错误的否定分支。
const enter = {key:"Enter",code:"Enter",which:13,keyCode:13};
const space = {key:" ",code:"Space",which:32,keyCode:32};
const other = {key:"Escape",code:"Escape",which:27,keyCode:27};

// 比较调用顺序、次数和参数。只归一事件形参，字符串和业务参数保留原语义。
function signature(call,param) {
  function encode(node) {
    if (ts.isParenthesizedExpression(node)) return encode(node.expression);
    if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
    if (param && ts.isIdentifier(param) && ts.isIdentifier(node) && node.text === param.text &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) return "$event";
    return node.getText();
  }
  function argument(node) {
    if (ts.isPropertyAccessExpression(node)) return argument(node.expression)+"."+node.name.text;
    return encode(node);
  }
  return JSON.stringify([call.expression.getText(),...call.arguments.map(argument)]);
}

function clickTargets(click) {
  if (!click) return [];
  if (!ts.isFunctionLike(click)) return [[JSON.stringify([click.getText()])]];
  const calls = [], targets = [];
  function collect(node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      calls.push(signature(node,click.parameters[0]?.name));
      return;
    }
    ts.forEachChild(node,collect);
  }
  if (click.body) collect(click.body);
  if (calls.length) targets.push(calls);
  const name = click.name ?? (ts.isVariableDeclaration(click.parent) ? click.parent.name : null);
  if (name) targets.push([JSON.stringify([name.getText()])]);
  return targets;
}

// 除兜底键外，逐个检查处理器中出现的其他按键值，防止指定字母键等额外激活。
function otherKeys(handlers) {
  const probes = new Map([["default",other]]);
  function visit(node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isStringLiteralLike(node)) {
      const key = node.text;
      if (key !== enter.key && key !== space.key) probes.set("key:"+key,{...other,key});
      if (key !== enter.code && key !== space.code) probes.set("code:"+key,{...other,code:key});
    } else if (ts.isNumericLiteral(node)) {
      const code = Number(node.text);
      if (![13,32].includes(code)) probes.set(code,{...other,keyCode:code,which:code});
    }
    ts.forEachChild(node,visit);
  }
  for (const handler of handlers) visit(handler.body);
  return [...probes.values()];
}

function actions(handler, event) {
  const param = handler.parameters[0]?.name;
  const calls = [];
  const names = new Map();
  if (param && ts.isObjectBindingPattern(param)) for (const field of param.elements)
    names.set(field.name.text,(field.propertyName ?? field.name).text);
  const aliases = new Map();
  function value(node) {
    if (ts.isParenthesizedExpression(node)) return value(node.expression);
    if (ts.isPropertyAccessExpression(node) && param && ts.isIdentifier(param) && node.expression.getText() === param.text)
      return event[node.name.text];
    if (ts.isIdentifier(node)) return aliases.has(node.text) ? aliases.get(node.text) : event[names.get(node.text)];
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const v=value(node.operand);
      return v === undefined ? undefined : !v;
    }
    if (!ts.isBinaryExpression(node)) return;
    const a=value(node.left), b=value(node.right);
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.BarBarToken: return a === true || b === true ? true : a === false && b === false ? false : undefined;
      case ts.SyntaxKind.AmpersandAmpersandToken: return a === false || b === false ? false : a === true && b === true ? true : undefined;
      case ts.SyntaxKind.EqualsEqualsToken:
      case ts.SyntaxKind.EqualsEqualsEqualsToken: return a === undefined || b === undefined ? undefined : a === b;
      case ts.SyntaxKind.ExclamationEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken: return a === undefined || b === undefined ? undefined : a !== b;
    }
  }

  // true 表示仍有路径可到达下一条语句。
  function walk(node) {
    if (!node || ts.isFunctionLike(node)) return true;
    if (ts.isVariableDeclaration(node) && node.initializer && (node.parent.flags & ts.NodeFlags.Const)) {
      if (ts.isIdentifier(node.name)) aliases.set(node.name.text,value(node.initializer));
      if (param && ts.isObjectBindingPattern(node.name) && node.initializer.getText() === param.getText())
        for (const field of node.name.elements) names.set(field.name.text,(field.propertyName ?? field.name).text);
    }
    if (ts.isBlock(node)) return node.statements.every(walk);
    if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) {
      walk(node.expression);
      return false;
    }
    if (ts.isBreakStatement(node)) return false;
    if (ts.isSwitchStatement(node)) {
      const key = value(node.expression);
      if (key === undefined) return true;
      const clauses = node.caseBlock.clauses;
      let start = clauses.findIndex(c=>ts.isCaseClause(c) && value(c.expression) === key);
      if (start < 0) start = clauses.findIndex(ts.isDefaultClause);
      if (start >= 0) for (const clause of clauses.slice(start)) {
        for (const statement of clause.statements) {
          if (ts.isBreakStatement(statement)) return true;
          if (!walk(statement)) return false;
        }
      }
      return true;
    }
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const test=value(node.expression ?? node.condition);
      const yes=test !== false && walk(node.thenStatement ?? node.whenTrue);
      const no=test !== true && walk(node.elseStatement ?? node.whenFalse);
      return yes || no;
    }
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && value(node.left) === false) return true;
      if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken && value(node.left) === true) return true;
    }
    if (ts.isCallExpression(node)) {
      const action=node.expression.getText();
      const receiver = param && ts.isIdentifier(param) ? param.text : null;
      if (receiver && ["preventDefault","stopPropagation","stopImmediatePropagation"].some(method=>action === receiver+"."+method))
        return true;
      calls.push(receiver && action === receiver+".currentTarget.click" ? "click" : signature(node,param));
      return true;
    }
    ts.forEachChild(node,child=>{walk(child);});
    return true;
  }
  walk(handler.body);
  return calls;
}

export function keyboardActivation(fields, implementation) {
  const targets=clickTargets(fields.get("onClick"));
  const handlers=["onKeyDown","onKeyUp"].map(name=>fields.get(name)).filter(Boolean)
    .map(ref=>ts.isFunctionLike(ref) ? ref : implementation?.(ref));
  if (!handlers.length || handlers.some(fn=>!fn?.body)) return false;
  if (otherKeys(handlers).some(key=>handlers.some(fn=>actions(fn,key).length))) return false;
  return [enter,space].every(key=>{
    const phases=handlers.map(fn=>actions(fn,key)).filter(calls=>calls.length);
    if (phases.length !== 1) return false;
    const [calls]=phases;
    return (calls.length === 1 && calls[0] === "click") ||
      targets.some(target=>target.length === calls.length && target.every((action,i)=>calls[i] === action));
  });
}
