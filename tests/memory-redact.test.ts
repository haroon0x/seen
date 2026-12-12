import { describe, expect, it } from "bun:test";
import { isPasswordRole, redactText } from "../src/memory/redact";

const PEM = [
  "-----BEGIN RSA PRIVATE KEY-----",
  "MIIEowIBAAKCAQEAvExampleKeyMaterial0000000000",
  "-----END RSA PRIVATE KEY-----",
].join("\n");

const JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

describe("redactText true positives", () => {
  const cases: Array<{ name: string; text: string; secret: string; type: string }> = [
    { name: "PEM private key", text: PEM, secret: "MIIEowIBAAKCAQEAvExampleKeyMaterial", type: "private_key" },
    { name: "JWT", text: `Authorization: Bearer ${JWT}`, secret: JWT, type: "jwt" },
    {
      name: "bearer token",
      text: "curl -H 'Authorization: Bearer abcdef1234567890ABCDEF' https://api.example.com",
      secret: "abcdef1234567890ABCDEF",
      type: "bearer",
    },
    {
      name: "mixed-case bearer token",
      text: "Authorization: Bearer AbCdEfGhIjKlMnOp",
      secret: "AbCdEfGhIjKlMnOp",
      type: "bearer",
    },
    {
      name: "basic auth",
      text: "Authorization: Basic dXNlcjpwYXNzd29yZA==",
      secret: "dXNlcjpwYXNzd29yZA==",
      type: "basic_auth",
    },
    {
      name: "unpadded basic auth",
      text: "Basic dXNlcjpwYXNz",
      secret: "dXNlcjpwYXNz",
      type: "basic_auth",
    },
    {
      name: "AWS access key",
      text: "export AWS_ACCESS_KEY_ID=AKIA" + "IOSFODNN7EXAMPLE",
      secret: "AKIA" + "IOSFODNN7EXAMPLE",
      type: "aws_key",
    },
    {
      name: "GitHub token",
      text: "GITHUB_TOKEN=ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789",
      secret: "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789",
      type: "github_token",
    },
    {
      name: "GitLab token",
      text: "CI_JOB_TOKEN=glpat-" + "abcdefghijklmnopqrst",
      secret: "glpat-" + "abcdefghijklmnopqrst",
      type: "gitlab_token",
    },
    {
      name: "Slack token",
      text: "slack: xoxb-" + "123456789012-abcdefghijkl",
      secret: "xoxb-" + "123456789012-abcdefghijkl",
      type: "slack_token",
    },
    {
      name: "Stripe secret key",
      text: "stripe sk_live_" + "abcdefghijklmnopqrstuvwx",
      secret: "sk_live_" + "abcdefghijklmnopqrstuvwx",
      type: "stripe_key",
    },
    {
      name: "OpenAI key",
      text: "openai sk-proj-" + "abcdefghijklmnopqrstuvwxyz0123456789",
      secret: "sk-proj-" + "abcdefghijklmnopqrstuvwxyz0123456789",
      type: "openai_key",
    },
    {
      name: "Anthropic key",
      text: "anthropic sk-ant-" + "api03-abcdefghijklmnopqrstuvwxyz",
      secret: "sk-ant-" + "api03-abcdefghijklmnopqrstuvwxyz",
      type: "anthropic_key",
    },
    {
      name: "Google API key",
      text: "google AIza" + "SyA1234567890abcdefghijklmnopqrstuv",
      secret: "AIza" + "SyA1234567890abcdefghijklmnopqrstuv",
      type: "google_key",
    },
    {
      name: "SendGrid key",
      text: "sendgrid SG." + "abcdefghijklmnop.qrstuvwxyz012345",
      secret: "SG." + "abcdefghijklmnop.qrstuvwxyz012345",
      type: "sendgrid_key",
    },
    {
      name: "npm token",
      text: "npm_" + "abcdefghijklmnopqrstuvwxyz0123456789",
      secret: "npm_" + "abcdefghijklmnopqrstuvwxyz0123456789",
      type: "npm_token",
    },
    {
      name: "PyPI token",
      text: "pypi-" + "AgEIcHlwaS5vcmcCJDkwNzY0YzQ5LTAx",
      secret: "pypi-" + "AgEIcHlwaS5vcmcCJDkwNzY0YzQ5LTAx",
      type: "pypi_token",
    },
    {
      name: "HuggingFace token",
      text: "huggingface hf_" + "abcdefghijklmnopqrstuvwxyz012345",
      secret: "hf_" + "abcdefghijklmnopqrstuvwxyz012345",
      type: "huggingface_token",
    },
    {
      name: "Twilio key",
      text: "twilio SK" + "0123456789abcdef0123456789abcdef",
      secret: "SK" + "0123456789abcdef0123456789abcdef",
      type: "twilio_key",
    },
    {
      name: "unquoted password assignment",
      text: "password: hunter2",
      secret: "hunter2",
      type: "secret",
    },
    {
      name: "quoted API key assignment",
      text: 'api_key = "correcthorsebatterystaple"',
      secret: "correcthorsebatterystaple",
      type: "secret",
    },
    {
      name: "client secret assignment",
      text: "client_secret=abcdef1234567890",
      secret: "abcdef1234567890",
      type: "secret",
    },
    {
      name: "env-var AWS secret",
      text: "AWS_SECRET_ACCESS_KEY=wJalr" + "XUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      secret: "wJalr" + "XUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      type: "secret",
    },
    {
      name: "env-var database password",
      text: "DB_PASSWORD=hunter2",
      secret: "hunter2",
      type: "secret",
    },
    {
      name: "camelCase auth token",
      text: "authToken=abcdef1234567890",
      secret: "abcdef1234567890",
      type: "secret",
    },
    {
      name: "JSON secret assignment",
      text: '{"password": "hunter2", "debug": false}',
      secret: "hunter2",
      type: "secret",
    },
    {
      name: "alphabetic password",
      text: "password = correcthorse",
      secret: "correcthorse",
      type: "secret",
    },
    {
      name: "MongoDB connection string",
      text: "mongodb://alice:s3cr3t@db.example.com:27017/prod",
      secret: "s3cr3t",
      type: "connection_string",
    },
    {
      name: "ODBC connection string",
      text: "Data Source=db.example.com;User Id=sa;Password=hunter2;",
      secret: "hunter2",
      type: "connection_string",
    },
    {
      name: "URL with userinfo",
      text: "https://alice:s3cr3t@internal.example.com/admin",
      secret: "s3cr3t",
      type: "connection_string",
    },
    {
      name: "Luhn-valid card",
      text: "Card on file 4111 1111 1111 1111 was declined",
      secret: "4111 1111 1111 1111",
      type: "card",
    },
    {
      name: "IBAN",
      text: "Pay to GB82WEST12345698765432",
      secret: "GB82WEST12345698765432",
      type: "iban",
    },
    {
      name: "SSN",
      text: "SSN 123-45-6789 on file",
      secret: "123-45-6789",
      type: "ssn",
    },
    {
      name: "CVV context",
      text: "cvv: 123",
      secret: "123",
      type: "cvv",
    },
    {
      name: "tokenized URL",
      text: "https://app.example.com/cb?access_token=tok_live_123456&state=xyz",
      secret: "tok_live_123456",
      type: "url_token",
    },
  ];

  for (const testCase of cases) {
    it(`redacts ${testCase.name}`, () => {
      const result = redactText(testCase.text);
      expect(result.text).not.toContain(testCase.secret);
      expect(result.count).toBeGreaterThanOrEqual(1);
      expect(result.types).toContain(testCase.type);
      expect(result.text).toContain("REDACTED");
    });
  }
});

describe("redactText false positives", () => {
  const prose = [
    "Please reset my password. The password reset flow now uses passkeys.",
    "The token expires in five minutes.",
    "Use the API key from the dashboard with your team.",
    "Call 555-123-4567 to book a table for four at 7pm.",
    "Version 1.2.3 shipped on 2026-01-15.",
    "Order 4111111111111112 was delivered yesterday.",
    "The secret garden is behind the old wall.",
    "Basic authentication is enabled on the staging server.",
    "Short bearer of responsibility, I suppose.",
    "key = value in this documentation example.",
    "token: expired",
    "password = ********",
    "A non-valid IBAN lookalike GB00WEST12345698765432 is not a real account.",
    "The build failed for the token refresh step.",
    "README says to set api_key and then restart the process.",
    "Set AWS_SECRET_ACCESS_KEY in the environment.",
    "sort_key = created_at",
    'sort_key: "created_at"',
    'public_key = "ssh-rsa AAAA0000"',
    "tokenizer = true",
    "monkey = business",
  ];

  for (const text of prose) {
    it(`leaves prose unchanged: ${text.slice(0, 32)}`, () => {
      const result = redactText(text);
      expect(result.text).toBe(text);
      expect(result.count).toBe(0);
      expect(result.types).toEqual([]);
    });
  }

  it("does not redact a 16-digit non-Luhn number", () => {
    const text = "Tracking number 1234 5678 9012 3456.";
    expect(redactText(text).count).toBe(0);
  });

  it("leaves a plain URL with ordinary query params alone", () => {
    const text = "Visit https://example.com/page?q=hello&lang=en for details.";
    expect(redactText(text).text).toBe(text);
  });

  it("is idempotent", () => {
    const once = redactText(`api_key="sk-proj-" + "abcdefghijklmnopqrstuvwx" and 123-45-6789`);
    const twice = redactText(once.text);
    expect(twice.count).toBe(0);
    expect(twice.text).toBe(once.text);
  });
});

describe("redactText counters", () => {
  it("counts every occurrence and lists each type once, sorted", () => {
    const text = [
      `token one ${JWT}`,
      `token two ${JWT}`,
      "ssn 123-45-6789",
      "ssn 987-65-4321",
    ].join("\n");
    const result = redactText(text);
    expect(result.count).toBe(4);
    expect(result.types).toEqual(["jwt", "ssn"]);
  });

  it("handles empty input", () => {
    expect(redactText("")).toEqual({ text: "", count: 0, types: [] });
  });
});

describe("isPasswordRole", () => {
  it("recognizes password and secure roles", () => {
    for (const role of [
      "password",
      "PasswordField",
      "AXSecureTextField",
      "secure input",
      "textfield password",
      "passcode",
      "user_passphrase",
    ]) {
      expect(isPasswordRole(role)).toBe(true);
    }
  });

  it("rejects ordinary roles and empty input", () => {
    for (const role of ["", "   ", null, undefined, "AXTextField", "SearchField", "button", "link"]) {
      expect(isPasswordRole(role)).toBe(false);
    }
  });
});
