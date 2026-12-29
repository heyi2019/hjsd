import ts from "typescript";

// 使用键盘事件真实的字段类型。另测普通按键，排除无条件调用和错误的否定分支。
const enter = {key:"Enter",code:"Enter",which:13,keyCode:13};
const space = {key:" ",code:"Space",which:32,keyCode:32};
const other = {key:"Escape",code:"Escape",which:27,keyCode:27};

function clickTargets(click) {
  const targets = new Set();
  if (!click) return targets;
  if (!ts.isFunctionLike(click)) targets.add(click.getText());
  else {
    function collect(node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) targets.add(node.expression.getText());
      ts.forEachChild(node,collect);
    }
    if (click.body) collect(click.body);
    if (click.name) targets.add(click.name.text);
    if (ts.isVariableDeclaration(click.parent)) targets.add(click.parent.name.getText());
  }
  return targets;
}

// 只解释与当前事件有关的判断。运行时业务条件可以阻止操作，但不能代替按键判断。
function activates(handler, event, targets) {
  const param = handler.parameters[0]?.name;
  if (!param || !handler.body) return false;
  const names = new Map();
  if (ts.isObjectBindingPattern(param)) for (const field of param.elements)
    names.set(field.name.text,(field.propertyName ?? field.name).text);
  function value(node) {
    if (ts.isParenthesizedExpression(node)) return value(node.expression);
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(param) && node.expression.getText() === param.text)
      return event[node.name.text];
    if (ts.isIdentifier(node)) return event[names.get(node.text)];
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
  let hit = false;
  // true 表示仍有路径可到达下一条语句。
  function walk(node) {
    if (!node || ts.isFunctionLike(node)) return true;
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
      if (targets.has(action) || (ts.isIdentifier(param) && action === param.text+".currentTarget.click")) hit=true;
    }
    ts.forEachChild(node,child=>{walk(child);});
    return true;
  }
  walk(handler.body);
  return hit;
}

export function keyboardActivation(fields, implementation) {
  const targets=clickTargets(fields.get("onClick"));
  const handlers=["onKeyDown","onKeyUp"].map(name=>fields.get(name)).filter(Boolean)
    .map(ref=>ts.isFunctionLike(ref) ? ref : implementation?.(ref));
  return handlers.every(fn=>fn && !activates(fn,other,targets)) &&
    [enter,space].every(key=>handlers.some(fn=>activates(fn,key,targets)));
}
