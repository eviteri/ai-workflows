const unwrapExport = (node) =>
  node.type === "ExportNamedDeclaration" || node.type === "ExportDefaultDeclaration"
    ? node.declaration
    : node;

const isArrowDeclaration = (node) => {
  const declaration = unwrapExport(node);

  return (
    declaration?.type === "VariableDeclaration" &&
    declaration.declarations.some((item) => item.init?.type === "ArrowFunctionExpression")
  );
};

const TOP_LEVEL_DECLARATION_TYPES = new Set([
  "TSTypeAliasDeclaration",
  "TSInterfaceDeclaration",
  "ClassDeclaration",
  "FunctionDeclaration"
]);

const isTopLevelDeclaration = (node) => {
  const declaration = unwrapExport(node);

  return isArrowDeclaration(node) || TOP_LEVEL_DECLARATION_TYPES.has(declaration?.type);
};

const isClassFunction = (node) =>
  node.type === "MethodDefinition" ||
  (node.type === "PropertyDefinition" && node.value?.type === "ArrowFunctionExpression");

const reportFunctionBoundaries = (context, nodes, predicate) => {
  for (let index = 1; index < nodes.length; index += 1) {
    const previous = nodes[index - 1];
    const current = nodes[index];

    if (
      previous &&
      current &&
      (predicate(previous) || predicate(current)) &&
      current.loc.start.line === previous.loc.end.line + 1
    ) {
      context.report({
        node: current,
        messageId: "missingBlankLine",
        fix: (fixer) => {
          const lineStart = context.sourceCode.getIndexFromLoc({
            line: current.loc.start.line,
            column: 0
          });

          return fixer.insertTextBeforeRange([lineStart, lineStart], "\n");
        }
      });
    }
  }
};

export const blankLinesBetweenFunctions = {
  meta: {
    type: "layout",
    docs: {
      description: "Require blank lines between top-level declarations and class members"
    },
    fixable: "whitespace",
    schema: [],
    messages: { missingBlankLine: "Expected a blank line between adjacent declarations." }
  },
  create: (context) => ({
    Program: (node) => reportFunctionBoundaries(context, node.body, isTopLevelDeclaration),
    ClassBody: (node) => reportFunctionBoundaries(context, node.body, isClassFunction)
  })
};
