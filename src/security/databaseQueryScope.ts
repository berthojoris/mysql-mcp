import { isDatabaseAllowed } from "../config/databaseScope";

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

/** Restricts explicitly named schemas while leaving ordinary table aliases alone. */
export const validateDatabaseQueryScope = (sql: string): { valid: boolean; error?: string } => {
  const tokens = tokenize(sql);
  const disallowed = new Set<string>();
  let inFromClause = false;
  let expectRelation = false;
  let expectBareDatabase = false;

  for (let index = 0; index < tokens.length; index++) {
    const value = tokens[index].value.toUpperCase();
    if (RELATION_END.has(value)) {
      inFromClause = false;
      expectRelation = false;
      continue;
    }
    if (value === "FROM") {
      inFromClause = true;
      expectRelation = true;
      continue;
    }
    if (value === "JOIN" || value === "UPDATE" || value === "INTO" || value === "REFERENCES" || value === "TO" || value === "DESCRIBE" || value === "DESC") {
      expectRelation = true;
      continue;
    }
    if (value === "TRUNCATE") {
      expectRelation = true;
      continue;
    }
    if (value === "TABLE") {
      expectRelation = true;
      continue;
    }
    if (value === "," && inFromClause) {
      expectRelation = true;
      continue;
    }
    if ((value === "DATABASE" || value === "SCHEMA") && ["CREATE", "ALTER", "DROP"].includes((tokens[index - 1]?.value || "").toUpperCase())) {
      expectRelation = true;
      expectBareDatabase = true;
      continue;
    }
    if (["VIEW", "PROCEDURE", "FUNCTION", "TRIGGER", "EVENT"].includes(value) &&
      ["CREATE", "ALTER", "DROP"].includes((tokens[index - 1]?.value || "").toUpperCase())) {
      expectRelation = true;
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
      if (database) disallowed.add(database);
      expectRelation = false;
      expectBareDatabase = false;
    }
  }

  if (/^\s*CREATE\s+(?:(?:UNIQUE|FULLTEXT|SPATIAL)\s+)?INDEX\b/i.test(sql) ||
    /^\s*CREATE\s+TRIGGER\b/i.test(sql)) {
    const onIndex = tokens.findIndex((token) => token.value.toUpperCase() === "ON");
    if (onIndex >= 0) {
      const database = checkTargetAt(tokens, onIndex + 1);
      if (database) disallowed.add(database);
    }
  }

  if (/^\s*CREATE\s+TABLE\b/i.test(sql)) {
    const likeIndex = tokens.findIndex((token) => token.value.toUpperCase() === "LIKE");
    if (likeIndex >= 0) {
      const database = checkTargetAt(tokens, likeIndex + 1);
      if (database) disallowed.add(database);
    }
  }

  // A schema-qualified function call also accesses that schema, though it is
  // not introduced by a table keyword.
  for (let index = 0; index + 3 < tokens.length; index++) {
    if (tokens[index].identifier && tokens[index + 1].value === "." &&
      tokens[index + 2].identifier && tokens[index + 3].value === "(") {
      disallowed.add(tokens[index].value);
    }
  }

  for (let index = 0; index + 4 < tokens.length; index++) {
    if (tokens[index].identifier && tokens[index + 1].value === "." &&
      tokens[index + 2].identifier && tokens[index + 3].value === "." &&
      (tokens[index + 4].identifier || tokens[index + 4].value === "*")) {
      disallowed.add(tokens[index].value);
    }
  }

  // SHOW TABLES FROM db uses a bare database name rather than db.table.
  if (/^\s*SHOW\s+(?:FULL\s+)?(?:TABLES|TABLE\s+STATUS)\b/i.test(sql)) {
    const showFrom = tokens.map((token, index) => token.value.toUpperCase() === "FROM" ? index : -1).filter((index) => index >= 0).pop();
    if (showFrom !== undefined && tokens[showFrom + 1]?.identifier && tokens[showFrom + 2]?.value !== ".") {
      disallowed.add(tokens[showFrom + 1].value);
    }
  }
  if (/^\s*SHOW\s+(?:FULL\s+)?(?:COLUMNS|FIELDS|INDEX|INDEXES|KEYS)\b/i.test(sql)) {
    const showFroms = tokens.map((token, index) => token.value.toUpperCase() === "FROM" ? index : -1).filter((index) => index >= 0);
    const databaseFrom = showFroms.length > 1 ? showFroms[showFroms.length - 1] : -1;
    if (databaseFrom >= 0 && tokens[databaseFrom + 1]?.identifier && tokens[databaseFrom + 2]?.value !== ".") {
      disallowed.add(tokens[databaseFrom + 1].value);
    }
  }

  const denied = [...disallowed].filter((database) => !isDatabaseAllowed(database));
  if (denied.length) {
    return {
      valid: false,
      error: `Access denied. SQL references database(s) outside the allowed list: ${denied.join(", ")}.`,
    };
  }
  return { valid: true };
};
