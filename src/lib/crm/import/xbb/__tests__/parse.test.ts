import { describe, expect, it } from "vitest";
import { parseXbbSheet } from "../parse";
import { makeXbbRows } from "./fixtures";

describe("parseXbbSheet", () => {
  it("parses format A and B regardless of column offset", () => {
    const a = parseXbbSheet(makeXbbRows({ format: "mine", customers: [{ name: "Acme BV", owner: "Ann Lee" }] }), "a.xlsx");
    expect(a.format).toBe("mine");
    expect(a.customers[0].ownerName).toBe("Ann Lee");
    const b = parseXbbSheet(makeXbbRows({ format: "pool", customers: [{ name: "Acme BV", prevOwner: "Bob" }] }), "b.xlsx");
    expect(b.format).toBe("pool");
    expect(b.customers[0].ownerName).toBe("Bob");
    expect(b.customers[0].type).toBe("prospect");
    expect(b.customers[0].rows).toEqual([5]);
  });

  it("rejects unknown formats and missing headers", () => {
    expect(parseXbbSheet([["客户名称"], [null], [null]], "x.xlsx").error).toBe("unsupportedFormat");
    expect(parseXbbSheet([["foo"]], "x.xlsx").error).toBe("headerNotFound");
  });

  it("skips and counts trailing empty rows", () => {
    const p = parseXbbSheet(
      makeXbbRows({ format: "mine", customers: [{ name: "A" }, { name: "B" }], trailingEmptyRows: 3000 }),
      "a.xlsx"
    );
    expect(p.customers).toHaveLength(2);
    expect(p.emptyRowsSkipped).toBe(3000);
    expect(p.dataRows).toBe(2);
  });

  it("folds continuation rows into the previous customer", () => {
    const p = parseXbbSheet(
      makeXbbRows({
        format: "mine",
        customers: [
          {
            name: "Acme",
            phone: "+593 2 123 4567",
            contact: { name: "Jan de Vries", email: "jan@acme.nl" },
            extra: [{ phone: "099 765 4321", contact: { name: "Eva Berg", phoneType: "手机", phone: "0612345678" } }],
          },
        ],
      }),
      "a.xlsx"
    );
    expect(p.continuationRows).toBe(1);
    const c = p.customers[0];
    expect(c.phones).toHaveLength(2);
    expect(c.contacts.map((x) => x.lastName)).toEqual(["de Vries", "Berg"]);
    expect(c.contacts[0]).toMatchObject({ firstName: "Jan", email: "jan@acme.nl" });
    expect(c.contacts[1].mobile).toBe("0612345678");
    expect(c.rows).toEqual([5, 6]);
  });

  it("warns on a leading continuation row and nameless contacts", () => {
    const rows = makeXbbRows({ format: "mine", customers: [{ extra: [{ phone: "0123456789" }] }] });
    expect(parseXbbSheet(rows, "a").warnings[0].code).toBe("continuationWithoutCustomer");
    const p = parseXbbSheet(
      makeXbbRows({ format: "mine", customers: [{ name: "X", contact: { email: "a@b.co" } }] }),
      "a"
    );
    expect(p.customers[0].warnings.map((w) => w.code)).toContain("contactWithoutName");
  });

  it("normalizes fields: multiple emails, junk phones, website, address URL, country", () => {
    const p = parseXbbSheet(
      makeXbbRows({
        format: "mine",
        customers: [
          {
            name: "Pabst   Roses",
            email: "info@pabst.ie   plants@pabst.ie; bad@",
            phone: "Azur Roses/ +593 2 123 4567",
            website: "www.pabst.ie",
            street: "Ecuador Calle 5 http://old.example.com",
            country: "厄瓜多尔Ecuador",
            stage: "成交客户-Closing customer",
            lastFollow: "一周内",
          },
        ],
      }),
      "a"
    );
    const c = p.customers[0];
    expect(c.name).toBe("Pabst Roses");
    expect(c.emails).toEqual(["info@pabst.ie", "plants@pabst.ie"]);
    expect(c.phones).toEqual(["+593 2 123 4567"]);
    expect(c.countryCode).toBe("EC");
    expect(c.type).toBe("customer");
    expect(c.website).toBe("https://www.pabst.ie");
    expect(c.billingStreet).toBe("Calle 5");
    const codes = c.warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(["invalidEmail", "nonPhoneValue", "urlInAddress"]));
    expect(c.descriptionLines.join("\n")).toContain("last follow-up 一周内");
    expect(c.descriptionLines.join("\n")).toContain("Unparsed phone values: Azur Roses");
  });

  it("uses the address URL as website when empty, and flags unknown countries", () => {
    const p = parseXbbSheet(
      makeXbbRows({ format: "mine", customers: [{ name: "Z", street: "1 Main St www.z.com", country: "Atlantis" }] }),
      "a"
    );
    expect(p.customers[0].website).toBe("https://www.z.com");
    expect(p.customers[0].countryCode).toBeNull();
    expect(p.customers[0].warnings.map((w) => w.code)).toContain("unknownCountry");
    expect(p.customers[0].descriptionLines.join()).toContain("Unrecognized country: Atlantis");
  });
});

describe("account type", () => {
  it("keeps 未成交 as prospect and maps whole values", () => {
    const p = parseXbbSheet(
      makeXbbRows({
        format: "mine",
        customers: [{ name: "A1", stage: "未成交" }, { name: "A2", stage: "成交客户-Closing customer" }, { name: "A3", stage: "渠道客户" }],
      }),
      "a.xlsx"
    );
    expect(p.customers.map((c) => c.type)).toEqual(["prospect", "customer", "distributor"]);
  });
});
