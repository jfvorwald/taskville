import { describe, expect, it } from "vitest";
import { localLine } from "../src/redact/context.ts";
import { maskMarker, redactJson, redactText } from "../src/redact/index.ts";

/** Windows counts CPU time in steps of this many microseconds: less reads as none at all. */
const TICK = 15_625;

/**
 * The CPU time of each piece of work, as other work on the machine makes this process wait: the
 * least of five runs. They take turns, so a machine that is slow for a while is so for all.
 */
function cpuTimes(...works: (() => unknown)[]): number[] {
  const least = works.map(() => Number.POSITIVE_INFINITY);
  for (let run = 0; run < 5; run++) {
    works.forEach((work, i) => {
      const before = process.cpuUsage();
      work();
      const { user, system } = process.cpuUsage(before);
      least[i] = Math.min(least[i] as number, user + system);
    });
  }
  return least.map((time) => Math.max(TICK, time));
}

const credential = ["sk", "-ant-", "synthetic-context-test-1234".repeat(6)].join("");
const physicalBreaks = ["\n", "\r", "\r\n", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029"];

describe("localLine", () => {
  it.each(physicalBreaks)("takes the first physical line across %j", (breakChar) => {
    expect.soft(localLine(`File a report${breakChar}private synthetic tail`)).toBe("File a report");
    expect.soft(localLine(` \t${breakChar}private synthetic tail`)).toBeUndefined();
  });

  // Decision #608 D1 (reviews 147 and 414): naming a feature, as in `password reset`, does not make
  // a credential word harmless. Its code or link can stand anywhere and be spelled in any way.
  it.each([
    ["a relative link", "Open the password reset at /reset/9WK4M7BTQE now"],
    ["a relative link before it", "Is /reset/9WK4M7BTQE right for the password reset page?"],
    ["a link with only a query", "Use reset?ticket=plumword to finish the password reset"],
    ["a numeric code before it", "Use 482913 to finish the password reset"],
    [
      "a code in other digits",
      "Use \u0664\u0668\u0662\u0669\u0661\u0663 to finish the password reset",
    ],
    ["a named code before it", "QWXKPL is the code for the password reset"],
    ["a code before a second feature", "Password reset: QWXKPL; token refresh follows"],
    ["a plain word", "plumword finishes the password reset"],
  ])("omits a feature name with %s", (_name, line) => {
    expect(localLine(line)).toBeUndefined();
  });

  it.each([
    ["a link", "Is /reset/9WK4M7BTQE right?\nIt opens the password reset page."],
    ["a code", "482913\nThat finishes the password reset."],
    ["a value given again on its own line", "Use orchid.\nPassword reset:\norchid"],
    ["a value given again and indented", "QWXKPL finishes the reset.\nPassword reset:\n  QWXKPL"],
    ["a word that a wrapped name explains", "plumword\nis what the API\nkey should be."],
    ["a name that wraps onto the next line", "plumword is the new API\nkey."],
  ])("omits a first line with %s that a later line explains", (_name, text) => {
    expect(localLine(text)).toBeUndefined();
  });

  // Review 420: a credential is found by the words of the text, not by how they are joined.
  it.each([
    ["a hyphen", "Use 482913 as the password-reset code"],
    ["another qualifier", "orchid is the license key"],
    ["a qualifier and a plural", "The access tokens are orchid and plum"],
    ["a word inside a name", "orchid goes into passwordResetValue"],
    ["an acronym", "orchid goes into DBTokenValue"],
    ["a joined lowercase name", "orchid is the authtoken"],
    ["a file name", "orchid is in token.txt"],
    ["a deploy key", "orchid opens it as the deploy key"],
    ["a recovery code", "482913 is the recovery code"],
    ["a one-time code", "482913 is the one-time code"],
    ["an OTP", "482913 is the OTP"],
    ["a digit after the word", "orchid is password1"],
    ["a plural setting name", "Put orchid into STRIPE_KEYS"],
    ["a capital inside the word", "PassCode: 482913"],
    ["a joined lowercase phrase", "Set passwordresetcode to 482913"],
    ["a joined token name", "Set tokenvalue to orchid"],
    ["refresh tokens", "The refresh tokens are orchid and plum"],
    ["an MFA code", "482913 is the MFA code"],
    ["a pairing code", "482913 is the pairing code"],
    ["a hyphen in the word", "Pass-code: 482913"],
    ["a plural of a short name", "The OTPs are 482913 and 112233"],
    ["a short name before an underscore", "Set OTP_VALUE to 482913"],
    ["a short name after an underscore", "Set MY_BEARER to orchid"],
    ["a token name with more words", "Set github_pat_value to orchid"],
    ["a long token name", "Set github_pat_rotation_account_password to plumword"],
    ["a joined lowercase code", "recoverycode: 482913"],
    ["capitals with a small plural", "The API KEYs are orchid and plum"],
    ["an underscore and camel case", "Set db_recoveryCode to 482913"],
  ])("omits a line that names a credential with %s", (_name, line) => {
    expect(localLine(line)).toBeUndefined();
  });

  it.each([
    ["a file name after the word", "orchid opens it.\nUse that as the secret\nkey.pem comes later"],
    ["U+0085 inside the name", "orchid is the new API\u0085key."],
    ["quotes around its second word", "orchid is the new API\n`key`."],
    ["a list between its words", "orchid is the new API\n- key"],
    ["quotes inside the word", 'orchid opens it.\nIt is the pass""word'],
    ["a program and its flag on two lines", "Use orchid as the mysql\n-p argument"],
    ["a continued command", 'DB=orchid\nredis-cli \\\n  auth "$DB"'],
    ["a word that wraps", "Use 482913 as your pass\ncode."],
    ["a word that wraps at U+0085", "Use 482913 as your pass\u0085code."],
    ["a password that wraps", "Use orchid as your pass\nword."],
    ["a wrapped and deeply indented word", `Use 482913 as your pass\n${" ".repeat(80)}code.`],
    ["a wrapped and deeply indented name", `Use orchid as your API\n${" ".repeat(80)}key.`],
    [
      "a long setting name that starts like a GitHub token",
      "482913\nSet github_pat_production_rotation_otp_value to that",
    ],
    ["a basic header below the word itself", "Use plumword for HTTP Basic\nBasic QTpBQUFB"],
  ])("omits a first line when a later line names a credential with %s", (_name, text) => {
    expect(localLine(text)).toBeUndefined();
  });

  it.each([
    "Sort the rows by the primary key",
    "Use the cache key of the project",
    "Which error code should the page show?",
    "How many tokens did this session use?",
    "Reset the code owners file",
    "The tokenizer splits the words",
    "Preset codes live in presets.ts",
    "Process keys in the order they come",
    "Forward it with ssh -p 2222 host",
  ])("keeps a line with an ordinary key, code or count: %s", (line) => {
    expect(localLine(`${line}\nThen run the tests.`)).toBe(line);
  });

  it("omits a named credential in every casing and with every joiner", () => {
    const pairs = [
      ..."api access client license master private signing deploy ssh recovery"
        .split(" ")
        .map((k) => [k, "key"]),
      ..."recovery reset login access mfa pairing verification".split(" ").map((k) => [k, "code"]),
      ..."access refresh session api".split(" ").map((k) => [k, "token"]),
      ["pass", "code"],
      ["pass", "phrase"],
      ["client", "secret"],
      ["password", "reset"],
    ] as const;
    const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
    const casings: ((first: string, second: string) => [string, string])[] = [
      (first, second) => [first, second],
      (first, second) => [first, title(second)],
      (first, second) => [title(first), title(second)],
      (first, second) => [first.toUpperCase(), title(second)],
      (first, second) => [first.toUpperCase(), second.toUpperCase()],
    ];
    const joiners = ["", " ", "-", "_", ".", "\n", "\u0085", "\n  - ", " `", '" "'];
    const shown: string[] = [];
    for (const [one, two] of pairs) {
      for (const casing of casings) {
        for (const ending of ["", "s"]) {
          for (const joiner of joiners) {
            // Only the kinds of codes and keys go over a line break. `pass` alone is a verb.
            if (one === "pass" && !["", " ", "-", "_"].includes(joiner)) continue;
            const [first, second] = casing(one, two);
            for (const text of [
              `orchid is the ${first}${joiner}${second}${ending}`,
              `orchid opens it.\nIt is the ${first}${joiner}${second}${ending}, as agreed.`,
            ]) {
              if (localLine(text) !== undefined) shown.push(text);
            }
          }
        }
      }
    }
    expect(shown).toEqual([]);
  });

  it("omits text when no string was supplied", () => {
    for (const value of [undefined, null, 123, ["synthetic"], { title: "synthetic" }]) {
      expect(localLine(value)).toBeUndefined();
    }
  });

  it("normalizes in-line controls and bidirectional overrides", () => {
    const line = localLine("Review \u0000files \u001b\u202e\u2066today\u2069");
    expect(line).toMatch(/Review.*files.*today/u);
    for (const control of ["\u0000", "\u001b", "\u202e", "\u2066", "\u2069"]) {
      expect(line).not.toContain(control);
    }
  });

  it("masks the entire credential before clipping the first line", () => {
    const line = localLine(`Inspect ${credential} checkpoint`);
    expect(line).toBe(`Inspect ${maskMarker("anthropic-key")} checkpoint`);

    const clipped = localLine(`${"🌱".repeat(88)} ${credential}`);
    expect(clipped).toMatch(/…$/u);
    expect(clipped).not.toContain("sk-ant-");
    expect([...(clipped ?? "")].length).toBeLessThanOrEqual(96);
  });

  it("omits a first line with chained password commands", () => {
    const input = "Review sshpass -p first123 mysql -phunter42\nprivate synthetic tail";
    expect(localLine(input)).toBeUndefined();
  });

  it("omits a first line with chained password commands and a quoted executable", () => {
    const input = 'Review sshpass -e "mysql" -phunter42\nprivate synthetic tail';
    expect(localLine(input)).toBeUndefined();
  });

  it.each([
    ["ANSI-C-quoted assignment", String.raw`MYSQL_PWD=$'orchid\tindigo92' mysql app`],
    ["assignment with an escaped space", String.raw`MYSQL_PWD=orchid\ indigo92 mysql app`],
    ["option with an escaped space", String.raw`mysql -porchid\ indigo92 app`],
    [
      "assignment joined across an apostrophe",
      String.raw`MYSQL_PWD='orchid'\''indigo92' mysql app`,
    ],
    ["SSH with bundled options", String.raw`ssh -vp 2222 host "mysql -p\"orchid indigo\" app"`],
    ["SSH with a quoted executable", String.raw`"ssh" host "mysql -p\"orchid indigo\" app"`],
  ])("protects password fragments in %s", (_name, command) => {
    expect(localLine(`${command}\nprivate synthetic tail`)).toBeUndefined();
  });

  it("keeps the SSH port and host in an ordinary first-line excerpt", () => {
    expect(localLine("ssh -v -p 2222 host\nprivate synthetic tail")).toBe("ssh -v -p 2222 host");
  });

  it("bounds and clips Unicode code points", () => {
    const seedling = "🌱";
    expect(localLine(seedling.repeat(96))).toBe(seedling.repeat(96));
    expect(localLine(seedling.repeat(97))).toBe(`${seedling.repeat(95)}…`);
  });

  it("preserves ordinary Unicode text", () => {
    const line = "Révision 日本語 🏳️‍🌈";
    expect(localLine(line)).toBe(line);
  });

  it.each([
    ["zero-width space before equals", "DB_PASSWORD\u200b="],
    ["word joiner in name", "DB_PASS\u2060WORD="],
    ["soft hyphen in name", "DB_PASS\u00adWORD="],
    ["zero-width no-break space in name", "DB_PASS\ufeffWORD="],
    ["combining grapheme joiner in name", "DB_PASS\u034fWORD="],
    ["variation selector in name", "DB_PASS\ufe0fWORD="],
    ["tab in password", "DB_PASS\tWORD="],
    ["tab after underscore", "DB_\tPASSWORD="],
  ])("protects a sensitive assignment with %s", (_name, assignment) => {
    const secret = "synthetic-quiet-thing";
    expect(redactText(`DB_PASSWORD=${secret}`).text).not.toContain(secret);
    expect(localLine(`${assignment}${secret}`) ?? "").not.toContain(secret);
  });

  describe("Bearer credentials", () => {
    const head = "synthetic-token";
    const tail = "-123456";
    const token = head + tail;

    it.each([
      ["no-break space", `Authorization: Bearer\u00a0${token}`],
      ["narrow no-break space", `Bearer\u202f${token}`],
      ["figure space", `Bearer\u2007${token}`],
      ["braille blank", `Bearer\u2800${token}`],
      ["zero-width space", `Bearer\u200b${token}`],
      ["soft hyphen", `Bearer\u00ad${token}`],
      ["hidden delimiter and split token", `Bearer\u200b${head}\u2060${tail}`],
      ["split scheme and token", `Bea\u2060rer\u200b${head}\u00ad${tail}`],
    ])("protects the token with %s", (_name, input) => {
      expect(redactText(`Authorization: Bearer ${token}`).text).not.toContain(token);
      const excerpt = localLine(input) ?? "";
      expect.soft(excerpt).not.toContain(head);
      expect.soft(excerpt).not.toContain(tail);
    });
  });

  it("masks a credential recognized by a sensitive field name on the next line", () => {
    const secret = "synthetic-quiet-thing";
    const multiline = `{"value":"${secret}",\n"name":"DB_PASSWORD"}`;
    expect(redactText(multiline).text).not.toContain(secret);
    const line = localLine(multiline) ?? "";
    expect(line).not.toContain(secret);
    expect(line).not.toContain("DB_PASSWORD");
  });

  it.each(physicalBreaks)("protects a value when %j precedes its sensitive name", (breakChar) => {
    const secret = "synthetic-quiet-thing";
    const input = `{"value":"${secret}","name":${breakChar}"DB_PASSWORD"}`;
    expect(localLine(input) ?? "").not.toContain(secret);
  });

  it("protects an earlier value when the sensitive name has an invisible character", () => {
    const secret = "synthetic-quiet-thing";
    const clean = `{"value":"${secret}",\n"name":"DB_PASSWORD"}`;
    expect(redactText(clean).text).not.toContain(secret);
    expect(localLine(clean.replace("DB_PASSWORD", "DB_PASS\u200bWORD")) ?? "").not.toContain(
      secret,
    );
  });

  it("shows nothing of a private key that crosses the first line", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nsynthetic body\n-----END PRIVATE KEY-----";
    const input = `Inspect ${pem} later visible words`;
    expect(redactText(input).text).toBe(`Inspect ${maskMarker("private-key")} later visible words`);
    // The later lines name a private key, so the line is omitted instead of masked (M11.08).
    expect(localLine(input)).toBeUndefined();
    const oneLine = `Inspect ${pem.replaceAll("\n", " ")}\nplain later words`;
    expect(localLine(oneLine) ?? "").not.toContain("synthetic body");
    expect(localLine(` \t\n${pem}`)).toBeUndefined();
  });

  it.each([
    ["a name split by double quotes", 'tool --pass"word" plumword'],
    ["a name split by empty quotes", "tool --pass''word=plumword"],
    ["a name split by a backslash", String.raw`DB_PASS\WORD=plumword`],
    ["a name split by translated quoting", 'tool --pass$""word=plumword'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test.
    ["a name split by an empty variable", "tool --pass${EMPTY}word plumword"],
    ["a name split by a bidirectional override", "tool DB_PASS\u202eWORD=plumword"],
    ["ANSI-C quoting", String.raw`printf %s $'\x70lumword'`],
    ["a registry login under bash -c", 'bash -c "docker login -p plumword registry.test"'],
    ["a Redis password over SSH", "ssh host 'redis-cli -a plumword'"],
    ["an eval of a MySQL password", "eval mysql -pplumword"],
    ["a database tool under docker exec", "docker exec db sh -c 'mysqladmin -pplumword ping'"],
    ["a user flag", "fixture -u demo:plumword"],
    ["a short auth flag", "http -a demo:plumword fixture.invalid"],
    ["a percent-joined user flag", "smbclient //host/share -U demo%plumword"],
    ["a URL with a password", "git clone https://demo:plumword@host.invalid/repo"],
    ["a URL with a token as its user", "open https://plumword@host.invalid"],
    ["a URL with a spaced password", 'psql "postgres://demo:plum word@host.invalid/db"'],
    ["a user and password without a scheme", "connect demo:plumword@host.invalid"],
    ["a basic header", "Authorization: Basic plumword"],
    ["a bare bearer token", "send Bearer plumword"],
    ["a bare basic token", "send basic cGx1bXdvcmQ9"],
    ["a split bearer scheme", 'send Bea""rer plumword'],
    ["a cookie header", "Cookie: sid=plumword"],
    ["an API key header", "send -H 'X-Api-Key: plumword'"],
    ["a password piped to sudo", "echo plumword | sudo -S ls"],
    ["a password piped to sudo -Sk", "echo plumword | sudo -Sk ls"],
    ["a password piped to sudo with other flags first", "echo plumword | sudo -k -S ls"],
    ["a password piped to chpasswd", "echo demo:plumword | chpasswd"],
    ["a password read from stdin", "cat plumword | tool --password-stdin"],
    ["a space-separated environment name", "set aws_secret_access_key plumword"],
    ["a password named in a sentence", "my password is plumword"],
    ["a password-shaped word after its name", "log in with password plumword42"],
    ["a plain word after its name", "log in with password plumword"],
    ["a plain word after a described name", "use the staging password plumword to log in"],
    ["a camel-case setting", "set apiKey plumword"],
    ["a password after a colon", "The password is: plumword"],
    ["a password named after its value", "plumword is the password"],
    ["a password between other words", "the password for staging: plumword"],
    ["a bearer value that starts like a word", "Bearer auth-plumword"],
    ["an API key in words", "the api key plumword goes in the header"],
    ["a letters-only basic value", "send Basic QTpBQUFB"],
    ["a password that starts like a feature", "Use password support.team to sign in"],
    ["a Redis password variable", "REDISCLI_AUTH=plumword redis-cli ping"],
    ["several passwords", "the passwords are plumword and orchidword"],
    ["a markup field", "<password>plumword</password>"],
    ["a password reset code", "Password reset code: 492815"],
    ["a password reset code in a sentence", "The password reset code is 492815"],
    ["a bare number after a feature", "password reset 492815"],
    ["a value after a feature name", "Password policy: plumword"],
    ["a Redis login", "redis-cli AUTH plumword"],
    ["a Redis login with a user", "redis-cli auth default plumword"],
    ["a Redis login in mixed case", "redis-cli Auth plumword"],
    ["a Redis login on its own", "AUTH default plumword"],
    ["a Redis server password", "redis-cli CONFIG SET requirepass plumword"],
    ["a Redis replica password", "CONFIG SET masterauth plumword"],
    ["the sshpass variable", "export SSHPASS=plumword"],
    ["a joined password name", "set dbpass to plumword"],
    ["a registry login", '"auth": "ZGVtbzpwbHVtd29yZA"'],
    ["a name on a later line", "value: plumword\nname: DB_PASSWORD"],
    ["a pipe into a later login", "echo plumword |\n docker login --password-stdin r.test"],
    ["a pipe that also carries errors", "echo plumword |&\n docker login --password-stdin r.test"],
    ["a pipe before a comment", "echo plumword | # sign in\n docker login --password-stdin r.test"],
    ["a pipe with errors before a comment", "echo plumword |& # go\n tool --password-stdin"],
    ["a pipe into a group", "echo plumword | {\n docker login --password-stdin r.test\n }"],
    ["a continued command", "tool plumword \\\n --as-password"],
    ["an Oracle login string", "sqlplus demo/plumword@db"],
    ["a dotted setting name", "git config user.password plumword"],
    ["an upper-case header name", "set X-API-KEY plumword"],
    ["a short auth flag with a leading digit", "http -a demo:4plumword fixture.invalid"],
    ["a secret store write", "echo plumword | gh secret set NAME"],
    ["a literal cluster secret", "kubectl create secret generic s --from-literal=db=plumword"],
    ["an SQL account password", "CREATE USER demo IDENTIFIED BY 'plumword'"],
    ["a passphrase read from a file descriptor", "echo plumword | gpg --passphrase-fd 0 -d f"],
    ["an account password flag", "useradd -p plumword demo"],
    ["a positional password hash", "openssl passwd -1 plumword"],
    ["a positional password with no flag", "mkpasswd plumword"],
    ["a netrc entry", "machine host.invalid login demo password plumword"],
    ["a short password label", "connect with pwd: plumword"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test.
    ["a name split by a sliced variable", "tool --pass${IFS:0:0}word plumword"],
  ])("omits the line for %s", (_name, input) => {
    expect(localLine(input)).toBeUndefined();
  });

  it.each([
    "Change the password. Then run the tests",
    "Rename getUserToken to readToken",
    "password: reset flow is broken on mobile",
    "Should I add a password reset page?",
    "Don't change the password reset copy",
    "Add a token counter to the header",
    "Add bearer token support to the client",
    "Fix the password form, then deploy",
    "Update the API key docs: they're out of date",
    "Set up token refresh",
    "Write tests for src/auth/token.ts",
    "Fix the password reset email and its tests",
  ])("prefers to omit the harmless mention %j over guessing", (prompt) => {
    expect(localLine(prompt)).toBeUndefined();
  });

  it("shows a complete fine-grained GitHub token as its mask", () => {
    const token = `github_pat_${"a1B2c3D4e5F".repeat(2)}_${"a1B2c3D4e5F6g7H8".repeat(4).slice(0, 59)}`;
    expect(localLine(`Check ${token} now`)).toBe(`Check ${maskMarker("github-token")} now`);
  });

  it("shows a fixed-format token in place only when nothing else can pass a credential", () => {
    expect(localLine(`Check ${credential} now`)).toBe(`Check ${maskMarker("anthropic-key")} now`);
    expect(localLine(`Check ${credential} with mysql -pplumword`)).toBeUndefined();
    const split = `${credential.slice(0, 2)}""${credential.slice(2)}`;
    expect(localLine(`Check ${credential} and ${split}`)).toBeUndefined();
  });

  it.each([
    ["double quotes", '""'],
    ["single quotes", "''"],
    ["a backslash", "\\"],
    ["quotes around the rest", '"'],
  ])("omits a token that continues past %s", (_name, join) => {
    for (let cut = 1; cut < credential.length; cut++) {
      const line = `Check ${credential.slice(0, cut)}${join}${credential.slice(cut)} now`;
      expect.soft(localLine(line), `cut ${cut}`).toBeUndefined();
    }
  });

  it.each([
    ["Anthropic", credential],
    ["GitHub", ["gh", "p_", "a1B2".repeat(9)].join("")],
    ["AWS", ["AK", "IA", "ABCD2345".repeat(2)].join("")],
  ])("shows no piece of a wrapped %s token at any break", (_name, token) => {
    for (let cut = 1; cut < token.length; cut++) {
      for (const wrap of ["\n", "\r\n    ", "\u0085", "\u2028"]) {
        const text = `Check ${token.slice(0, cut)}${wrap}${token.slice(cut)} and then deploy`;
        // Either nothing, or a mask that covers the whole first piece.
        expect
          .soft(localLine(text) ?? "", `cut ${cut}`)
          .toMatch(/^(?:Check \[REDACTED:[a-z-]+\])?$/);
      }
    }
  });

  it.each([
    ["two quoted pieces", '"', '"\n"'],
    ["single quotes", "'", "'\n  '"],
    ["joined strings", '"', '" +\n  "'],
    ["strings joined by a dot", '"', '" .\n  "'],
    ["a list of strings", '["', '",\n "'],
    ["adjacent shell strings", '"', '"\\\n"'],
  ])("shows no piece of a token split into %s", (_name, open, split) => {
    const token = `ghp_${"Ab3".repeat(12)}`;
    for (let cut = 1; cut < token.length; cut++) {
      const text = `Check ${open}${token.slice(0, cut)}${split}${token.slice(cut)}" now`;
      expect.soft(localLine(text), `cut ${cut}`).toBeUndefined();
    }
  });

  it.each([
    ["plus signs", '" + "'],
    ["commas", '", "'],
    ["adjacent strings", "' '"],
    ["dots", "' . '"],
    ["shell quoting", `"'`],
  ])("shows no piece of a token joined on one line by %s", (_name, join) => {
    const token = `ghp_${"Ab3".repeat(12)}`;
    const pieces = [token.slice(0, 4), token.slice(4, 16), token.slice(16, 28), token.slice(28)];
    expect(localLine(`Check "${pieces.join(join)}" now`)).toBeUndefined();
    expect(localLine(`Check "${pieces.join(join)}"\nthen deploy`)).toBeUndefined();
    const [first, ...rest] = pieces;
    expect(localLine(`Check "${first}${join}${rest[0]}" +\n "${rest.slice(1).join(join)}"`)).toBe(
      undefined,
    );
  });

  it.each([
    ["a comment after the first piece", 'const parts = ["ghp_", // prefix\n "Ab3"];'],
    ["a comment that names nothing", 'x = "sk-ant-" # first half\n "api03"'],
    ["words after the first piece", "the token starts with ghp_ and\nthen Ab3Ab3"],
    ["a Slack app token's first letters", 'x = ["xapp-", // app\n "1-A0"]'],
    ["a less common access key prefix", 'id = "ABIA" // rest below\n"ABCD"'],
    ["a web token's first letters", 'jwt = "eyJhbGci" // header\n"OiJI"'],
    ["an access key's first letters", 'id = "AKIA" /* rest below */\n"ABCD"'],
  ])("omits the start of a known token with %s", (_name, input) => {
    expect(localLine(input)).toBeUndefined();
  });

  it("shows its own output again unchanged", () => {
    const once = localLine(`Check ghp_${"Ab3".repeat(12)} now`);
    expect(once).toBe("Check [REDACTED:github-token] now");
    expect(localLine(once)).toBe(once);
    expect(localLine("Check [REDACTED:github-token] password plumword")).toBeUndefined();
  });

  it.each([
    ["dots", "."],
    ["dashes", "-"],
    ["underscores", "_"],
    ["quotes", '"'],
    ["pluses", "+ "],
    ["a dotted word", "a."],
    ["assignments", "a="],
  ])("stays fast on a long run of %s", (_name, piece) => {
    // By how it grows, whatever the machine: four times the text takes about four times as long,
    // and 16 times where each character looks at all the others.
    const line = (length: number) => `Progress${piece.repeat(length / piece.length)}done`;
    const [long = 0, short = 0] = cpuTimes(
      () => localLine(line(240_000)),
      () => localLine(line(60_000)),
    );
    expect(long / short).toBeLessThan(10);
  });

  it("omits a flag spelled in joined strings", () => {
    expect(localLine('run(["tool", "--pass" + "word", "plumword"])')).toBeUndefined();
  });

  it("keeps a line whose quoted token is already masked", () => {
    const token = `ghp_${"Ab3".repeat(12)}`;
    expect(localLine(`Check ${token}\nthen deploy`)).toBe("Check [REDACTED:github-token]");
  });

  it.each([
    "Fix the login bug on the settings page",
    "Fix the login page - the button is off",
    "Write a basic test for the parser",
    "Add basic authentication to the proxy",
    "Why does `pnpm build` fail with --force?",
    "The user can't log in after we rotate keys",
    "Use curl to check the health route",
    "Why does sudo ask me twice?",
    'Rename the "Save" button to "Keep"',
    'Use "Save", "Keep" and "Close" as labels',
    "Check http://localhost:3000/health again",
    "Open a PR for git@github.com:org/repo.git",
    "Set PORT=8080 and restart",
    "Make the author name bold",
    "Review PR 594 and tell me what's left",
    "mysql migrations are slow",
    'Let\'s ship "dark mode" today',
    "tokens: how many did we use?",
    "key: value parsing is wrong in config.ts",
    "ssh -v -p 2222 host",
    "Check `http://localhost:3000` again",
    "Plot it with sk-learn",
    "The auth page is slow",
    "redis-cli info shows too many clients",
    "Bypass the cache and surpass the old compass overpass demo",
    "Make the tests pass",
    "Fix the OAuth redirect",
  ])("keeps the ordinary prompt %j", (prompt) => {
    expect(localLine(`${prompt}\nprivate synthetic tail`)).toBe(prompt);
  });

  it("omits every generated line that passes a credential", () => {
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 8) % limit;
    };
    const pick = <T>(items: readonly T[]) => items[random(items.length)] as T;
    const head = "plumword";
    const tail = "orchidword";
    const secrets = [
      `${head}${tail}`,
      `'${head} ${tail}'`,
      `"${head} ${tail}"`,
      `'${head}'${tail}`,
      `"${head} "${tail}`,
      `${head}\\ ${tail}`,
      `$'${head}\\'${tail}'`,
      `\\"${head} ${tail}\\"`,
      `${head}'\\''${tail}`,
      `'$${head}'${tail}`,
      `"\${${head}}"${tail}`,
    ];
    const commands = [
      (s: string) => `tool --password ${s} host`,
      (s: string) => `tool --password=${s} host`,
      (s: string) => `tool "--password=${s}" host`,
      (s: string) => `tool --pass'word' ${s} host`,
      (s: string) => `mysql -p${s} app`,
      (s: string) => `mysqldump "-p"${s} app`,
      (s: string) => `mysql --pass"word"=${s} app`,
      (s: string) => `sshpass -p ${s} ssh -p 2222 host`,
      (s: string) => `sshpass -p x mysql -p${s} app`,
      (s: string) => `docker login -u me -p ${s} registry.test`,
      (s: string) => `podman "login" --password ${s} registry.test`,
      (s: string) => `curl -u demo:${s} https://fixture.invalid`,
      (s: string) => `curl --user=demo:${s} https://fixture.invalid`,
      (s: string) => `curl -H "Authorization: Bearer ${s}" https://fixture.invalid`,
      (s: string) => `psql postgres://demo:${s}@host.invalid/db`,
      (s: string) => `DB_PASSWORD=${s} run`,
      (s: string) => `export API_TOKEN=${s}`,
      (s: string) => `MYSQL_PWD=${s} mysql app`,
      (s: string) => `the password: ${s} please`,
      (s: string) => `docker exec ct su --command=docker login -p ${s} r.test`,
    ];
    const wrappers = [
      (s: string) => s,
      (s: string) => `bash -c '${s}'`,
      (s: string) => `bash -c "${s}"`,
      (s: string) => `ssh host "${s}"`,
      (s: string) => `bash -c '${s.replaceAll("'", "'\\''")}'`,
      (s: string) => `ssh host "${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`,
      (s: string) => `bash -c $'${s.replaceAll("'", "\\'")}'`,
      (s: string) => `eval ${s}`,
      (s: string) => `docker exec db sh -c "${s}"`,
      (s: string) => `echo $(${s})`,
    ];
    const shown: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      const command = pick(commands)(pick(secrets));
      const line = pick(["", "Run ", "Fix this: "]) + pick(wrappers)(command);
      if (localLine(line) !== undefined) shown.push(line);
    }
    expect({ count: shown.length, first: shown.slice(0, 3) }).toEqual({ count: 0, first: [] });
  });

  it.each([
    ["quoted flags", "--a'".repeat(60_000)],
    ["assignments", "a=".repeat(120_000)],
    ["one word", "a".repeat(240_000)],
    ["dashes", "-".repeat(240_000)],
    ["short auth flags", "-a.".repeat(80_000)],
    ["sensitive names and spaces", "token ".repeat(40_000)],
    ["a name before spaces", `token${" ".repeat(240_000)}x`],
    ["URL schemes", "://".repeat(80_000)],
    ["header words", "basic ".repeat(40_000)],
  ])("reads a 240,000 character line of %s in one pass", (_name, line) => {
    // A scan that revisits the line for each position cannot finish within the test timeout.
    expect(() => localLine(line)).not.toThrow();
  });
});

it("gives the same line when it is applied again to a clipped line", () => {
  for (let words = 0; words < 12; words++) {
    const line = localLine(
      `${"word ".repeat(words)}AKIAABCDEFGHIJKLMNOP ${"then update the list of colors ".repeat(5)}`,
    );
    expect(line).toMatch(/…$/u);
    expect(localLine(line)).toBe(line);
  }
  for (let pad = 40; pad < 96; pad++) {
    const line = localLine(
      `${"x".repeat(pad)} AKIAABCDEFGHIJKLMNOP and more words after it, a few`,
    );
    if (line !== undefined) expect(localLine(line), line).toBe(line);
  }
});

it.each([
  'DB=plumword\nmysql -p"$DB" app',
  "export DB=plumword\nmysql -p$DB app",
  'db = "plumword"\nconnect(password=db)',
  "$db := 'plumword'\n\nthen log in with --password $db",
  'read -r DB <<< plumword\nmysql -p"$DB" app',
  'echo plumword | read DB\nmysql -p"$DB" app',
  'set -x DB plumword\nmysql -p"$DB" app',
  "DB: plumword\nlogin --password DB",
  "printf %s plumword > db.txt\nmysql -p$(cat db.txt) app",
  "Use `plumword` for the database\nmysql -p<that word> app",
])("omits a first line that assigns a value a later line uses as a credential: %j", (text) => {
  expect(localLine(text)).toBeUndefined();
});

it("keeps a first line with an assignment when no later line passes a credential", () => {
  expect(localLine("Set retries = 3 in the config\nThen run the tests")).toBe(
    "Set retries = 3 in the config",
  );
});

it.each([
  "plumword\nis the database password.",
  "Fix the login page\nThen run mysql -phunter42 app",
  "plumword\n\nSteps\n\n1. Use the word above as the API key",
])("omits the line when any later text may pass a credential: %j", (text) => {
  expect(localLine(text)).toBeUndefined();
});

it("omits an opaque token that wraps before its inner equals sign", () => {
  const half = "qzxvkjwpmbtr".repeat(4);
  expect(localLine(`Check ${half}\n=${"Q7Z2L9V4N8R1W6K3H5G0J".repeat(2)}`)).toBeUndefined();
});

it("omits a reset link after a feature name", () => {
  const link = "https://x.test/reset/ab12cd34-ef56-ab78-cd90-ef12ab34cd56";
  expect(localLine(`Password reset… ${link} for the admin`)).toBeUndefined();
  expect(localLine(`Password reset page ${link} for the admin`)).toBeUndefined();
});

it.each([
  ["alone", (token: string) => token],
  ["in a question", (token: string) => `Is it ${token}?`],
  ["before a colon", (token: string) => `${token}: is it still valid`],
  ["in angle brackets", (token: string) => `Check <${token}> next`],
  ["in a sentence", (token: string) => `Check ${token} next`],
  ["in quotes", (token: string) => `Check "${token}", next`],
])("omits an opaque token that only its whole value shows as one, %s", (_name, place) => {
  // Neither side of the equals sign has upper case, lower case and digits on its own.
  const token = `${"qzxvkjwpmbtr".repeat(4)}=${"Q7Z2L9V4N8R1W6K3H5G0J".repeat(3).slice(0, 48)}`;
  expect(token).toHaveLength(97);
  expect(redactJson(token).value).toBe(maskMarker("high-entropy"));
  expect(redactText(token).spans).toEqual([]);
  expect(localLine(place(token))).toBeUndefined();
});

it("keeps a masked token that ends a question before a later line", () => {
  const token = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;
  const mask = maskMarker("github-token");
  expect(localLine(`Which label suits ${token}?\nLater text`)).toBe(`Which label suits ${mask}?`);
  expect(localLine(`Check ${token.slice(0, 12)}?\n${token.slice(12)}`)).toBeUndefined();
});

it("gives every clipped line again, wherever the clip falls", () => {
  const phrases = [
    "a tokens-per-minute chart and more words",
    "sk-learn models and more words",
    "👩‍💻 family 👨‍👩‍👧 and more words",
    "a page with basic authentication notes",
  ];
  const lost: string[] = [];
  for (const phrase of phrases) {
    for (let pad = 60; pad <= 96; pad++) {
      const line = localLine(
        `${"go on ".repeat(20).slice(0, pad - 1)} ${phrase} ${"etc ".repeat(20)}`,
      );
      if (line !== undefined && localLine(line) !== line) lost.push(line);
    }
  }
  expect(lost).toEqual([]);
});
