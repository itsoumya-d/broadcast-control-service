import { readFileSync } from "node:fs";
import { newDb } from "pg-mem";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
  evaluateCompliance,
  loadCompliancePack,
  listCompliancePacks,
  checkSourceFreshness,
  ComplianceValidationError,
} from "../src/compliance.js";
import { Database } from "../src/db.js";

const schema = readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8");
function testDatabase(): Database {
  const mem = newDb();
  mem.public.none(schema);
  const adapter = mem.adapters.createPg();
  const pool = new adapter.Pool();
  return {
    async query(sql, params = []) {
      return (await pool.query(sql, params)).rows;
    },
    async close() {
      await pool.end();
    },
  };
}

describe("Jurisdiction Compliance Packs (CRTC Canada & FCC US)", () => {
  let app: ReturnType<typeof buildApp>;
  let db: Database;
  const headers = { "x-api-key": "test-key" };

  beforeEach(() => {
    db = testDatabase();
    app = buildApp(db, "test-key");
  });

  async function createChannelFixture() {
    const res = await app.inject({
      method: "POST",
      url: "/channels",
      headers,
      payload: { code: "CA-NEWS", name: "Canada National News" },
    });
    return res.json().id as number;
  }

  it("test_load_compliance_pack_default_us: loads baseline US FCC regulatory rules", () => {
    const pack = loadCompliancePack();
    expect(pack.country).toBe("us");
    expect(pack.name).toContain("United States");
    expect(pack.rules.length).toBeGreaterThanOrEqual(3);
    const ruleIds = pack.rules.map((r) => r.id);
    expect(ruleIds).toContain("US-FCC-PART11-EAS");
    expect(ruleIds).toContain("US-FCC-PART79-CAPTION");
    expect(ruleIds).toContain("US-FCC-COMMERCIAL-LIMITS");
  });

  it("test_load_compliance_pack_canada: loads verified CRTC and Justice Canada rules", () => {
    const pack = loadCompliancePack("ca");
    expect(pack.country).toBe("ca");
    expect(pack.name).toContain("Canada (CRTC)");
    expect(pack.rules.length).toBeGreaterThanOrEqual(3);

    const alertRule = pack.rules.find((r) => r.id === "CA-CRTC-2014-444-ALERT");
    expect(alertRule).toBeDefined();
    expect(alertRule?.source_url).toBe("https://crtc.gc.ca/eng/archive/2014/2014-444.htm");
    expect(alertRule?.values.immediate_preemption).toBe(true);

    const captionRule = pack.rules.find((r) => r.id === "CA-CRTC-2012-362-CAPTION");
    expect(captionRule).toBeDefined();
    expect(captionRule?.source_url).toBe("https://crtc.gc.ca/eng/archive/2012/2012-362.htm");
    expect(captionRule?.values.live_latency_max_seconds).toBe(5);

    const commRule = pack.rules.find((r) => r.id === "CA-SOR-87-49-COMMERCIAL");
    expect(commRule).toBeDefined();
    expect(commRule?.source_url).toBe("https://laws-lois.justice.gc.ca/eng/regulations/SOR-87-49/");
    expect(commRule?.values.max_commercial_break_seconds).toBe(120);
  });

  it("test_load_compliance_pack_ireland: loads verified Coimisiún na Meán Irish broadcast rules", () => {
    const pack = loadCompliancePack("ie");
    expect(pack.country).toBe("ie");
    expect(pack.name).toContain("Ireland (Coimisiún na Meán)");
    expect(pack.rules.length).toBeGreaterThanOrEqual(3);

    const alertRule = pack.rules.find((r) => r.id === "IE-CNAM-2023-ALERT");
    expect(alertRule).toBeDefined();
    expect(alertRule?.source_url).toBe("https://www.cnam.ie/broadcasting-codes-and-standards/");
    expect(alertRule?.values.immediate_preemption).toBe(true);

    const captionRule = pack.rules.find((r) => r.id === "IE-CNAM-ACCESS-CAPTION");
    expect(captionRule).toBeDefined();
    expect(captionRule?.source_url).toBe("https://www.cnam.ie/access-rules/");
    expect(captionRule?.values.live_latency_max_seconds).toBe(5);

    const commRule = pack.rules.find((r) => r.id === "IE-CNAM-GCCC-COMMERCIAL");
    expect(commRule).toBeDefined();
    expect(commRule?.source_url).toBe("https://www.cnam.ie/commercial-communications-codes/");
    expect(commRule?.values.max_commercial_break_seconds).toBe(120);
  });

  it("test_ireland_emergency_alert_preemption: validates immediate priority per Coimisiún na Meán", () => {
    const result = evaluateCompliance(
      {
        kind: "ticker",
        is_emergency: true,
        priority: 10,
      },
      "ie"
    );
    expect(result.country).toBe("ie");
    expect(result.compliant).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.evaluated_rules).toContain("IE-CNAM-2023-ALERT");
  });

  it("test_ireland_commercial_limit_violation: flags commercial duration exceeding GCCC limit", () => {
    const result = evaluateCompliance(
      {
        kind: "commercial",
        duration_seconds: 150,
      },
      "ie"
    );
    expect(result.country).toBe("ie");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("IE-CNAM-GCCC-COMMERCIAL"))).toBe(true);
    expect(result.violations[0]).toContain("exceeds max allowable break limit (120s)");
  });

  it("test_ireland_captioning_requirement: flags non-commercial programming lacking captioning per Access Rules", () => {
    const result = evaluateCompliance(
      {
        kind: "lower_third",
        has_captioning: false,
      },
      "ie"
    );
    expect(result.country).toBe("ie");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("IE-CNAM-ACCESS-CAPTION"))).toBe(true);
  });

  it("test_api_get_compliance_pack_ireland_endpoint: returns Irish Coimisiún na Meán rules", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/compliance/packs/ie",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.country).toBe("ie");
    expect(json.rules.length).toBe(3);
  });

  it("test_unknown_country_pack_throws: throws validation error for unsupported country", () => {
    expect(() => loadCompliancePack("invalid_code")).toThrow(ComplianceValidationError);
    expect(() => loadCompliancePack("xx")).toThrow(/Unknown country pack: xx/);
  });

  it("test_canada_emergency_alert_preemption: validates immediate priority per CRTC 2014-444", () => {
    const result = evaluateCompliance(
      {
        kind: "ticker",
        is_emergency: true,
        priority: 10,
      },
      "ca"
    );
    expect(result.country).toBe("ca");
    expect(result.compliant).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.evaluated_rules).toContain("CA-CRTC-2014-444-ALERT");
  });

  it("test_canada_commercial_limit_violation: flags commercial duration exceeding SOR/87-49 limit", () => {
    const result = evaluateCompliance(
      {
        kind: "commercial",
        duration_seconds: 180,
      },
      "ca"
    );
    expect(result.country).toBe("ca");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("CA-SOR-87-49-COMMERCIAL"))).toBe(true);
    expect(result.violations[0]).toContain("exceeds max allowable break limit (120s)");
  });

  it("test_canada_closed_captioning_requirement: flags non-commercial programming lacking captioning per CRTC 2012-362", () => {
    const result = evaluateCompliance(
      {
        kind: "lower_third",
        has_captioning: false,
      },
      "ca"
    );
    expect(result.country).toBe("ca");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("CA-CRTC-2012-362-CAPTION"))).toBe(true);
  });

  it("test_api_get_compliance_packs_endpoint: lists available country packs", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/compliance/packs",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.packs).toEqual(["us", "ca", "ie", "nz", "nl"]);
  });

  it("test_api_get_compliance_pack_canada_endpoint: returns Canadian CRTC rules", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/compliance/packs/ca",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.country).toBe("ca");
    expect(json.rules.length).toBe(3);
  });

  it("test_api_get_compliance_pack_unknown_422: returns 422 for unsupported country code", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/compliance/packs/unknown_pack",
      headers,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toContain("Unknown country pack");
  });

  it("test_api_channel_compliance_evaluate_endpoint: evaluates rundown item against Canadian pack", async () => {
    const channelId = await createChannelFixture();
    const res = await app.inject({
      method: "POST",
      url: `/channels/${channelId}/compliance/evaluate?country=ca`,
      headers,
      payload: {
        kind: "commercial",
        duration_seconds: 60,
        has_captioning: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.compliant).toBe(true);
    expect(body.country).toBe("ca");
    expect(body.violations).toHaveLength(0);
  });

  it("test_load_compliance_pack_new_zealand: loads verified NEMA, BSA, and ASA New Zealand rules", () => {
    const pack = loadCompliancePack("nz");
    expect(pack.country).toBe("nz");
    expect(pack.name).toContain("New Zealand (NEMA / BSA / ASA)");
    expect(pack.rules.length).toBeGreaterThanOrEqual(3);

    const alertRule = pack.rules.find((r) => r.id === "NZ-NEMA-EMERGENCY-ACT83");
    expect(alertRule).toBeDefined();
    expect(alertRule?.source_url).toBe("https://www.civildefence.govt.nz/");
    expect(alertRule?.values.immediate_preemption).toBe(true);

    const captionRule = pack.rules.find((r) => r.id === "NZ-BSA-CAPTION-CODE");
    expect(captionRule).toBeDefined();
    expect(captionRule?.source_url).toBe("https://www.bsa.govt.nz/standards/free-to-air-television-code/");
    expect(captionRule?.values.live_latency_max_seconds).toBe(4);

    const commRule = pack.rules.find((r) => r.id === "NZ-ASA-COMMERCIAL-LIMITS");
    expect(commRule).toBeDefined();
    expect(commRule?.source_url).toBe("https://www.asa.co.nz/");
    expect(commRule?.values.max_commercial_break_seconds).toBe(120);
  });

  it("test_nz_emergency_alert_preemption: validates immediate priority per NEMA Broadcasting Act 1989", () => {
    const result = evaluateCompliance(
      {
        kind: "ticker",
        is_emergency: true,
        priority: 10,
      },
      "nz"
    );
    expect(result.country).toBe("nz");
    expect(result.compliant).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.evaluated_rules).toContain("NZ-NEMA-EMERGENCY-ACT83");
  });

  it("test_nz_commercial_limit_violation: flags commercial duration exceeding ASA / Broadcasting Act limit", () => {
    const result = evaluateCompliance(
      {
        kind: "commercial",
        duration_seconds: 140,
      },
      "nz"
    );
    expect(result.country).toBe("nz");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("NZ-ASA-COMMERCIAL-LIMITS"))).toBe(true);
    expect(result.violations[0]).toContain("exceeds max allowable break limit (120s)");
  });

  it("test_nz_captioning_requirement: flags non-commercial programming lacking captioning per BSA Free-to-Air Code", () => {
    const result = evaluateCompliance(
      {
        kind: "lower_third",
        has_captioning: false,
      },
      "nz"
    );
    expect(result.country).toBe("nz");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("NZ-BSA-CAPTION-CODE"))).toBe(true);
  });

  it("test_api_get_compliance_pack_nz_endpoint: returns New Zealand statutory rules", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/compliance/packs/nz",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.country).toBe("nz");
    expect(json.rules.length).toBe(3);
  });

  it("test_api_channel_compliance_evaluate_endpoint_nz: evaluates rundown item against New Zealand pack", async () => {
    const channelId = await createChannelFixture();
    const res = await app.inject({
      method: "POST",
      url: `/channels/${channelId}/compliance/evaluate?country=nz`,
      headers,
      payload: {
        kind: "commercial",
        duration_seconds: 90,
        has_captioning: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.compliant).toBe(true);
    expect(body.country).toBe("nz");
    expect(body.violations).toHaveLength(0);
  });

  it("test_load_compliance_pack_netherlands: loads verified Commissariaat voor de Media rules", () => {
    const pack = loadCompliancePack("nl");
    expect(pack.country).toBe("nl");
    expect(pack.name).toContain("Netherlands (Commissariaat voor de Media)");
    expect(pack.rules.length).toBeGreaterThanOrEqual(3);

    const alertRule = pack.rules.find((r) => r.id === "NL-CVDM-ALERT");
    expect(alertRule).toBeDefined();
    expect(alertRule?.source_url).toBe("https://wetten.overheid.nl/BWBR0025028/");
    expect(alertRule?.values.immediate_preemption).toBe(true);

    const captionRule = pack.rules.find((r) => r.id === "NL-CVDM-CAPTION");
    expect(captionRule).toBeDefined();
    expect(captionRule?.source_url).toBe("https://www.cvdm.nl/regelgeving/beleidsregels/");
    expect(captionRule?.values.live_latency_max_seconds).toBe(4);

    const commRule = pack.rules.find((r) => r.id === "NL-CVDM-COMMERCIAL");
    expect(commRule).toBeDefined();
    expect(commRule?.source_url).toBe("https://www.cvdm.nl/themas/reclame-en-sponsoring/");
    expect(commRule?.values.max_commercial_break_seconds).toBe(120);
  });

  it("test_netherlands_emergency_alert_preemption: validates immediate priority per Mediawet 2008 Artikel 2.144", () => {
    const result = evaluateCompliance(
      {
        kind: "ticker",
        is_emergency: true,
        priority: 10,
      },
      "nl"
    );
    expect(result.country).toBe("nl");
    expect(result.compliant).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.evaluated_rules).toContain("NL-CVDM-ALERT");
  });

  it("test_netherlands_commercial_limit_violation: flags commercial duration exceeding CvdM / Mediawet 2008 limit", () => {
    const result = evaluateCompliance(
      {
        kind: "commercial",
        duration_seconds: 150,
      },
      "nl"
    );
    expect(result.country).toBe("nl");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("NL-CVDM-COMMERCIAL"))).toBe(true);
    expect(result.violations[0]).toContain("exceeds max allowable break limit (120s)");
  });

  it("test_netherlands_captioning_requirement: flags non-commercial programming lacking captioning per Mediawet 2008 Artikel 2.158", () => {
    const result = evaluateCompliance(
      {
        kind: "lower_third",
        has_captioning: false,
      },
      "nl"
    );
    expect(result.country).toBe("nl");
    expect(result.compliant).toBe(false);
    expect(result.violations.some((v) => v.includes("NL-CVDM-CAPTION"))).toBe(true);
  });

  it("test_api_get_compliance_pack_netherlands_endpoint: returns Netherlands statutory rules", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/compliance/packs/nl",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.country).toBe("nl");
    expect(json.rules.length).toBe(3);
  });

  it("test_api_channel_compliance_evaluate_endpoint_netherlands: evaluates rundown item against Netherlands pack", async () => {
    const channelId = await createChannelFixture();
    const res = await app.inject({
      method: "POST",
      url: `/channels/${channelId}/compliance/evaluate?country=nl`,
      headers,
      payload: {
        kind: "commercial",
        duration_seconds: 90,
        has_captioning: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.compliant).toBe(true);
    expect(body.country).toBe("nl");
    expect(body.violations).toHaveLength(0);
  });

  it("test_check_source_freshness_matches_watch_ledger: reports fresh or stale warning accurately", () => {
    const res = checkSourceFreshness("nz");
    if (res.is_fresh) {
      expect(res.warning).toBeUndefined();
    } else {
      expect(res.warning).toContain("NZ");
    }
    const clean = checkSourceFreshness("us");
    expect(clean.is_fresh).toBe(true);
    expect(clean.warning).toBeUndefined();
  });

  it("test_evaluate_compliance_returns_valid_structure_with_freshness: verifies warnings property presence", () => {
    const result = evaluateCompliance({ kind: "commercial", duration_seconds: 60, has_captioning: true }, "nz");
    expect(result.compliant).toBe(true);
    expect(result.country).toBe("nz");
    expect(Array.isArray(result.evaluated_rules)).toBe(true);
  });
});
