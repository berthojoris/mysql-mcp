import SecurityLayer from "../security/securityLayer";
import { FeatureConfig, ToolCategory } from "../config/featureConfig";
import { dbConfig } from "../config/config";
import { validateDatabaseAccess } from "../config/databaseScope";
import { validateDatabaseQueryScope } from "../security/databaseQueryScope";

const readOnly = () => new SecurityLayer(new FeatureConfig("list,read,utility"));
const withExecute = () =>
  new SecurityLayer(new FeatureConfig("list,read,utility,update,delete,execute"));

describe("SecurityLayer.validateQuery - quoted content", () => {
  it.each([
    "SELECT * FROM t WHERE color = '#fff'",
    "SELECT * FROM t WHERE note = 'a;b'",
    "SELECT * FROM t WHERE note = 'x -- y'",
    "SELECT * FROM t WHERE note = '/* not a comment */'",
    "SELECT * FROM t WHERE note = \"it's; fine\"",
    "SELECT * FROM t WHERE note = 'it''s # ok'",
    "SELECT `a#b` FROM t",
    "SELECT * FROM t WHERE note = 'grant access'",
    "SELECT * FROM t;",
  ])("accepts %s", (query) => {
    expect(readOnly().validateQuery(query)).toEqual({ valid: true, queryType: "SELECT" });
  });

  it.each([
    ["SELECT 1 # comment", "Comments not allowed"],
    ["SELECT 1 -- comment", "Comments not allowed"],
    ["SELECT 1 /* comment */", "Comments not allowed"],
    ["SELECT 1; SELECT 2", "Multiple statements"],
    ["SELECT 1; DROP TABLE t", "Multiple statements"],
    // A quote inside a backtick identifier must not hide a real comment
    ["SELECT `x'` # ' FROM t", "Comments not allowed"],
    // Unterminated literals are checked against the raw text
    ["SELECT 1 -- it's", "Comments not allowed"],
  ])("rejects %s", (query, error) => {
    const result = readOnly().validateQuery(query);
    expect(result.valid).toBe(false);
    expect(result.error).toContain(error);
  });

  it("checks literals with backslashes against the raw text", () => {
    // Under NO_BACKSLASH_ESCAPES the literal ends at \' and # starts a comment
    const result = readOnly().validateQuery("SELECT 'a\\' # ', 1");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Comment");
  });

  it("still detects dangerous keywords hidden by quoted identifiers", () => {
    const result = withExecute().validateQuery("SELECT * FROM `mysql`.`user`");
    expect(result.valid).toBe(false);
  });

  it("still detects dangerous keywords when a literal contains a backslash", () => {
    const result = withExecute().validateQuery(
      "SELECT * FROM `mysql`.`user` WHERE name = 'a\\\\b'",
    );
    expect(result.valid).toBe(false);
  });

  it("does not let a quote inside an identifier hide a dangerous function", () => {
    const result = withExecute().validateQuery(
      "SELECT `x'`, LOAD_FILE('/etc/passwd'), ' ` FROM t",
    );
    expect(result.valid).toBe(false);
  });
});

describe("SecurityLayer.validateQuery - common table expressions", () => {
  it("requires execute permission for WITH ... SELECT", () => {
    const result = readOnly().validateQuery("WITH x AS (SELECT 1) SELECT * FROM x");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("execute");
  });

  it("classifies WITH ... SELECT as SELECT", () => {
    expect(
      withExecute().validateQuery(
        "WITH RECURSIVE x (n) AS (SELECT 1), `y` AS (SELECT ')' AS p) SELECT * FROM x, y",
        true,
      ),
    ).toEqual({ valid: true, queryType: "SELECT" });
  });

  it("classifies WITH ... UPDATE by its main statement", () => {
    expect(
      withExecute().validateQuery(
        "WITH ids AS (SELECT id FROM a) UPDATE b SET flag = 1 WHERE id IN (SELECT id FROM ids)",
        true,
      ),
    ).toEqual({ valid: true, queryType: "UPDATE" });
  });

  it("requires delete permission for WITH ... DELETE", () => {
    const security = new SecurityLayer(new FeatureConfig("list,read,execute"));
    const result = security.validateQuery(
      "WITH ids AS (SELECT id FROM a) DELETE FROM b WHERE id IN (SELECT id FROM ids)",
      true,
    );
    expect(result.valid).toBe(false);
    expect(result.error).toContain("delete");
  });

  it.each([
    "WITH x AS SELECT 1",
    "WITH x AS (SELECT 1 SELECT * FROM x",
    "WITH x AS (SELECT 'a\\'') SELECT * FROM x",
  ])("rejects unparseable WITH clause %s", (query) => {
    expect(withExecute().validateQuery(query, true).valid).toBe(false);
  });
});

describe("SecurityLayer.validateQuery - qualified system schema names", () => {
  it.each([
    "SELECT * FROM mysql . user",
    "SELECT * FROM mysql\n.\nuser",
    "SELECT * FROM `mysql` . `user`",
  ])("blocks %s even with execute permission", (query) => {
    const result = withExecute().validateQuery(query, true);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("MYSQL.USER");
  });

  it.each([
    "SELECT * FROM information_schema . tables",
    "SELECT * FROM sys . processlist",
  ])("requires execute permission for %s", (query) => {
    const result = readOnly().validateQuery(query);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("execute");
  });

  it("still accepts qualified names of the connected schema", () => {
    expect(readOnly().validateQuery("SELECT o . id FROM orders o")).toEqual({
      valid: true,
      queryType: "SELECT",
    });
  });
});

describe("Multi-database allowlist and secondary database permissions", () => {
  const originalDatabase = dbConfig.database;
  const originalAllowed = [...dbConfig.allowedDatabases];
  const originalSecondaryPerms = [...dbConfig.allowedDatabasesPermissions];

  beforeEach(() => {
    dbConfig.database = "mydb";
    dbConfig.allowedDatabases = ["database_a", "database_b"];
    dbConfig.allowedDatabasesPermissions = ["list", "read"];
  });

  afterAll(() => {
    dbConfig.database = originalDatabase;
    dbConfig.allowedDatabases = originalAllowed;
    dbConfig.allowedDatabasesPermissions = originalSecondaryPerms;
  });

  it("allows reading from secondary databases while blocking writes/DDL on them", () => {
    expect(validateDatabaseAccess("database_a", [ToolCategory.READ]).valid).toBe(true);
    expect(validateDatabaseAccess("database_a", [ToolCategory.LIST]).valid).toBe(true);
    expect(validateDatabaseAccess("database_a", [ToolCategory.CREATE]).valid).toBe(false);
    expect(validateDatabaseAccess("database_a", [ToolCategory.DDL]).valid).toBe(false);
    expect(validateDatabaseAccess("mydb", [ToolCategory.DDL]).valid).toBe(true);
    expect(validateDatabaseAccess("other_db", [ToolCategory.READ]).valid).toBe(false);
  });

  it("allows copying table structure and rows from read-only secondary database to primary", () => {
    expect(
      validateDatabaseQueryScope("CREATE TABLE mydb.users_copy LIKE database_a.users").valid,
    ).toBe(true);
    expect(
      validateDatabaseQueryScope("INSERT INTO mydb.users_copy SELECT * FROM database_a.users").valid,
    ).toBe(true);
    expect(
      validateDatabaseQueryScope("SELECT * FROM mydb.orders o JOIN database_a.users u ON o.user_id = u.id").valid,
    ).toBe(true);
    expect(validateDatabaseQueryScope("SHOW TABLES FROM database_a").valid).toBe(true);
  });

  it("blocks writes, deletes, and DDL targeting read-only secondary databases", () => {
    expect(
      validateDatabaseQueryScope("INSERT INTO database_a.users SELECT * FROM mydb.users").valid,
    ).toBe(false);
    expect(
      validateDatabaseQueryScope("UPDATE database_a.users SET name = 'x' WHERE id = 1").valid,
    ).toBe(false);
    expect(
      validateDatabaseQueryScope("UPDATE mydb.a, database_a.b SET mydb.a.x = 1").valid,
    ).toBe(false);
    expect(
      validateDatabaseQueryScope("DELETE FROM database_a.users WHERE id = 1").valid,
    ).toBe(false);
    expect(
      validateDatabaseQueryScope("DROP TABLE database_a.users").valid,
    ).toBe(false);
    expect(
      validateDatabaseQueryScope("CREATE TABLE database_a.new_tbl LIKE mydb.users").valid,
    ).toBe(false);
  });

  it("inherits main permissions when secondary permissions override is empty", () => {
    dbConfig.allowedDatabasesPermissions = [];
    expect(validateDatabaseAccess("database_a", [ToolCategory.DDL]).valid).toBe(true);
    expect(validateDatabaseQueryScope("DROP TABLE database_a.users").valid).toBe(true);
  });
});
