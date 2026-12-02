import { isDatabaseAllowed, isDatabaseOperationAllowed } from "../config/databaseScope";
import { ToolCategory } from "../config/featureConfig";

interface SqlToken {
  value: string;
  identifier: boolean;
}

const tokenize = (sql: string): SqlToken[] => {
  const tokens: SqlToken[] = [];
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      let value = "";
      index++;
      while (index < sql.length) {
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            value += quote;
            index += 2;
            continue;
          }
          index++;
          break;
        }
        if (sql[index] === "\\" && quote !== "`") {
          value += sql[index + 1] || "";
          index += 2;
          continue;
        }
        value += sql[index++];
      }
      if (quote !== "'") tokens.push({ value, identifier: true });
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = index++;
      while (index < sql.length && /[A-Za-z0-9_$]/.test(sql[index])) index++;
      tokens.push({ value: sql.slice(start, index), identifier: true });
      continue;
    }
    tokens.push({ value: char, identifier: false });
    index++;
  }
  return tokens;
};

const RELATION_END = new Set([
  "WHERE", "GROUP", "ORDER", "HAVING", "LIMIT", "OFFSET", "UNION", "SET",
  "VALUES", "VALUE", "ON", "USING", "RETURNING", "WINDOW", "FOR", "LOCK",
]);

const checkTargetAt = (tokens: SqlToken[], start: number): string | undefined => {
  let index = start;
  while (["LOW_PRIORITY", "IGNORE", "QUICK", "TEMPORARY", "IF", "NOT", "EXISTS", "ONLY"].includes((tokens[index]?.value || "").toUpperCase())) {
    index++;
  }
  const first = tokens[index];
  if (!first?.identifier || first.value === "") return undefined;
  if (tokens[index + 1]?.value === "." && tokens[index + 2]?.identifier) {
    return first.value;
  }
  return undefined;
};

const WRITE_INSERT_CATEGORIES = [ToolCategory.CREATE, ToolCategory.EXECUTE];
const WRITE_UPDATE_CATEGORIES = [ToolCategory.UPDATE, ToolCategory.EXECUTE];
const WRITE_DELETE_CATEGORIES = [ToolCategory.DELETE];
const DDL_CATEGORIES = [ToolCategory.DDL];
const READ_CATEGORIES = [ToolCategory.READ];
const INFO_CATEGORIES = [ToolCategory.LIST, ToolCategory.READ];

const detectStatementKind = (tokens: SqlToken[]): string => {
  let index = 0;
  const first = (tokens[index]?.value || "").toUpperCase();
  if ((first === "EXPLAIN" || first === "DESCRIBE" || first === "DESC") &&
    (tokens[index + 1]?.value || "").toUpperCase() === "ANALYZE") {
    index += 2;
    if ((tokens[index]?.value || "").toUpperCase() === "FORMAT" &&
      tokens[index + 1]?.value === "=" &&
      (tokens[index + 2]?.value || "").toUpperCase() === "TREE") {
      index += 3;
    }
    return (tokens[index]?.value || "").toUpperCase();
  }
  if (first === "WITH") {
    let depth = 0;
    for (let i = 1; i < tokens.length; i++) {
      const val = tokens[i].value.toUpperCase();
      if (val === "(") depth++;
      else if (val === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0 && ["SELECT", "INSERT", "REPLACE", "UPDATE", "DELETE"].includes(val)) {
        return val;
      }
    }
  }
  return first;
};

/** Restricts explicitly named schemas while leaving ordinary table aliases alone. */
export const validateDatabaseQueryScope = (sql: string): { valid: boolean; error?: string } => {
  const tokens = tokenize(sql);
  const statementKind = detectStatementKind(tokens);
  const isInfo = ["SHOW", "DESCRIBE", "DESC", "EXPLAIN", "HELP"].includes(statementKind);
  const isDdl = ["CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME"].includes(statementKind);
  const readCategories = isInfo ? INFO_CATEGORIES : READ_CATEGORIES;

  const usages: Array<{ database: string; categories: ToolCategory[] }> = [];
  const recordUsage = (database: string | undefined, categories: ToolCategory[]) => {
    if (database) usages.push({ database, categories });
  };

  let inFromClause = false;
  let inUpdateTargets = false;
  let expectRelation = false;
  let expectBareDatabase = false;
  let expectedCategories: ToolCategory[] = readCategories;

  for (let index = 0; index < tokens.length; index++) {
    const value = tokens[index].value.toUpperCase();
    if (RELATION_END.has(value)) {
      inFromClause = false;
      inUpdateTargets = false;
      expectRelation = false;
      continue;
    }
    if (value === "FROM") {
      inFromClause = true;
      inUpdateTargets = false;
      expectRelation = true;
      expectedCategories = statementKind === "DELETE" ? WRITE_DELETE_CATEGORIES : readCategories;
      continue;
    }
    if (value === "JOIN") {
      expectRelation = true;
      expectedCategories = statementKind === "DELETE" ? WRITE_DELETE_CATEGORIES : readCategories;
      continue;
    }
    if (value === "UPDATE") {
      inUpdateTargets = true;
      expectRelation = true;
      expectedCategories = WRITE_UPDATE_CATEGORIES;
      continue;
    }
    if (value === "INTO") {
      expectRelation = true;
      expectedCategories = (statementKind === "INSERT" || statementKind === "REPLACE")
        ? WRITE_INSERT_CATEGORIES
        : readCategories;
      continue;
    }
    if (value === "REFERENCES") {
      expectRelation = true;
      expectedCategories = readCategories;
      continue;
    }
    if (value === "TO" || value === "TRUNCATE") {
      expectRelation = true;
      expectedCategories = isDdl ? DDL_CATEGORIES : readCategories;
      continue;
    }
    if (value === "DESCRIBE" || value === "DESC") {
      expectRelation = true;
      expectedCategories = INFO_CATEGORIES;
      continue;
    }
    if (value === "TABLE") {
      expectRelation = true;
      expectedCategories = isDdl ? DDL_CATEGORIES : readCategories;
      continue;
    }
    if (value === "," && inFromClause) {
      expectRelation = true;
      expectedCategories = statementKind === "DELETE" ? WRITE_DELETE_CATEGORIES : readCategories;
      continue;
    }
    if (value === "," && inUpdateTargets) {
      expectRelation = true;
      expectedCategories = WRITE_UPDATE_CATEGORIES;
      continue;
    }
    if ((value === "DATABASE" || value === "SCHEMA") && ["CREATE", "ALTER", "DROP"].includes((tokens[index - 1]?.value || "").toUpperCase())) {
      expectRelation = true;
      expectBareDatabase = true;
      expectedCategories = DDL_CATEGORIES;
      continue;
    }
    if (["VIEW", "PROCEDURE", "FUNCTION", "TRIGGER", "EVENT"].includes(value) &&
      ["CREATE", "ALTER", "DROP"].includes((tokens[index - 1]?.value || "").toUpperCase())) {
      expectRelation = true;
      expectedCategories = DDL_CATEGORIES;
      continue;
    }

    if (expectRelation) {
      let bareIndex = index;
      if (expectBareDatabase) {
        while (["IF", "NOT", "EXISTS"].includes((tokens[bareIndex]?.value || "").toUpperCase())) {
          bareIndex++;
        }
      }
      const database = expectBareDatabase && tokens[bareIndex]?.identifier
        ? tokens[bareIndex].value
        : checkTargetAt(tokens, index);
      recordUsage(database, expectedCategories);
      expectRelation = false;
      expectBareDatabase = false;
    }
  }

  if (/^\s*CREATE\s+(?:(?:UNIQUE|FULLTEXT|SPATIAL)\s+)?INDEX\b/i.test(sql) ||
    /^\s*CREATE\s+TRIGGER\b/i.test(sql)) {
    const onIndex = tokens.findIndex((token) => token.value.toUpperCase() === "ON");
    if (onIndex >= 0) {
      recordUsage(checkTargetAt(tokens, onIndex + 1), DDL_CATEGORIES);
    }
  }

  if (/^\s*CREATE\s+TABLE\b/i.test(sql)) {
    const likeIndex = tokens.findIndex((token) => token.value.toUpperCase() === "LIKE");
    if (likeIndex >= 0) {
      recordUsage(checkTargetAt(tokens, likeIndex + 1), READ_CATEGORIES);
    }
  }

  // A schema-qualified function call also accesses that schema, though it is
  // not introduced by a table keyword.
  for (let index = 0; index + 3 < tokens.length; index++) {
    if (tokens[index].identifier && tokens[index + 1].value === "." &&
      tokens[index + 2].identifier && tokens[index + 3].value === "(") {
      recordUsage(tokens[index].value, readCategories);
    }
  }

  for (let index = 0; index + 4 < tokens.length; index++) {
    if (tokens[index].identifier && tokens[index + 1].value === "." &&
      tokens[index + 2].identifier && tokens[index + 3].value === "." &&
      (tokens[index + 4].identifier || tokens[index + 4].value === "*")) {
      recordUsage(tokens[index].value, readCategories);
    }
  }

  // SHOW TABLES FROM db uses a bare database name rather than db.table.
  if (/^\s*SHOW\s+(?:FULL\s+)?(?:TABLES|TABLE\s+STATUS)\b/i.test(sql)) {
    const showFrom = tokens.map((token, index) => token.value.toUpperCase() === "FROM" ? index : -1).filter((index) => index >= 0).pop();
    if (showFrom !== undefined && tokens[showFrom + 1]?.identifier && tokens[showFrom + 2]?.value !== ".") {
      recordUsage(tokens[showFrom + 1].value, INFO_CATEGORIES);
    }
  }
  if (/^\s*SHOW\s+(?:FULL\s+)?(?:COLUMNS|FIELDS|INDEX|INDEXES|KEYS)\b/i.test(sql)) {
    const showFroms = tokens.map((token, index) => token.value.toUpperCase() === "FROM" ? index : -1).filter((index) => index >= 0);
    const databaseFrom = showFroms.length > 1 ? showFroms[showFroms.length - 1] : -1;
    if (databaseFrom >= 0 && tokens[databaseFrom + 1]?.identifier && tokens[databaseFrom + 2]?.value !== ".") {
      recordUsage(tokens[databaseFrom + 1].value, INFO_CATEGORIES);
    }
  }

  const deniedScope = new Set<string>();
  const deniedPermissions = new Set<string>();

  for (const { database, categories } of usages) {
    if (!isDatabaseAllowed(database)) {
      deniedScope.add(database);
    } else if (!isDatabaseOperationAllowed(database, categories)) {
      deniedPermissions.add(database);
    }
  }

  if (deniedScope.size > 0) {
    return {
      valid: false,
      error: `Access denied. SQL references database(s) outside the allowed list: ${[...deniedScope].join(", ")}.`,
    };
  }
  if (deniedPermissions.size > 0) {
    return {
      valid: false,
      error: `Permission denied: Secondary database(s) (${[...deniedPermissions].join(", ")}) do not allow this SQL operation under --databases-permissions.`,
    };
  }
  return { valid: true };
};
