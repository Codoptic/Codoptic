import ts from 'typescript';

/**
 * The names other files can import from a script, `default` included, read by TypeScript's parser. Null when the list cannot be
 * known from the file alone (`export * from`), so nobody concludes that a name is gone.
 */
export function exportedByFile(file: string, text: string): Set<string> | null {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const names = new Set<string>();
  const bound = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements) if (ts.isBindingElement(element)) bound(element.name);
  };
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) names.add('default');
    else if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) return null;
      if (ts.isNamespaceExport(statement.exportClause)) names.add(statement.exportClause.name.text);
      else for (const item of statement.exportClause.elements) names.add(item.name.text);
    } else if (ts.canHaveModifiers(statement)) {
      const modifiers = ts.getModifiers(statement) ?? [];
      if (!modifiers.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (modifiers.some((item) => item.kind === ts.SyntaxKind.DefaultKeyword)) names.add('default');
      else if (ts.isVariableStatement(statement)) for (const declared of statement.declarationList.declarations) bound(declared.name);
      else if ('name' in statement && statement.name && ts.isIdentifier(statement.name as ts.Node)) names.add((statement.name as ts.Identifier).text);
    }
  }
  return names;
}
