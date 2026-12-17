import { describe, expect, it } from "vitest";
import { departmentNamesMatch, departmentRelation, normalizeDepartmentLabel, sameDepartment } from "./department";
import type { Course, Profile } from "./types";

const profile = { department: "圖資", department_code: null } as Profile;
const course = { department: "圖書資訊學系", raw_department: "圖資一", department_code: null } as Course;

describe("official department identity", () => {
  it("recognizes an exact official name across undergraduate, evening and graduate divisions only", () => {
    const day = { ...profile, division: "日間部", department_identity: "D:10:department",
      official_department_type: "department", official_department_name_zh: "圖書資訊學系" } as Profile;
    const grad = { ...course, division: "研究所", department_identity: "G:106:department",
      official_department_type: "department", official_department_name_zh: "圖書資訊學系碩士班" } as Course;
    expect(sameDepartment(grad, day)).toBe(true);
    expect(sameDepartment({ ...grad, division: "進修部", department_identity: "C:10:department",
      official_department_name_zh: "圖書資訊學系" }, day)).toBe(true);
    expect(sameDepartment({ ...grad, official_department_name_zh: "資訊管理學系碩士班" }, day)).toBe(false);
    expect(sameDepartment({ ...grad, official_department_type: "program" }, day)).toBe(false);
  });
  it("normalizes grade and official suffixes", () => {
    expect(normalizeDepartmentLabel("圖書資訊學系碩士班")).toBe("圖書資訊");
    expect(normalizeDepartmentLabel("圖資一")).toBe("圖資");
  });

  it("recognizes a local abbreviation as the official department name", () => {
    expect(departmentNamesMatch("圖資", "圖書資訊學系")).toBe(true);
    expect(sameDepartment(course, profile)).toBe(true);
    expect(departmentRelation(course, profile)).toBe("same_department");
  });

  it("returns bounded relation categories without exposing department labels", () => {
    expect(departmentRelation({ ...course, department: "資訊工程學系", raw_department: "" } as Course, profile)).toBe("other_department");
    expect(departmentRelation({ ...course, department: "", raw_department: "" } as Course, profile)).toBe("unknown");
    expect(departmentRelation(course, undefined)).toBe("unknown");
  });

  it("does not merge unrelated department names", () => {
    expect(departmentNamesMatch("資工", "資訊管理學系")).toBe(false);
    expect(departmentNamesMatch("企業管理學系", "國際企業管理學程")).toBe(false);
    expect(departmentNamesMatch("企業管理學系", "企業財稅管理學分學程")).toBe(false);
  });

  it("does not merge official identities with different codes or types", () => {
    const department = {
      department: "企業管理學系",
      department_identity: "D:0E:department",
      department_code: "0E",
      division_code: "D",
      raw_department: "企管四",
    } as Course;
    const programProfile = {
      ...profile,
      department: "國際企業管理學程",
      department_identity: "D:K14:program",
      department_code: "K14",
      division_code: "D",
    } as Profile;
    expect(sameDepartment(department, programProfile)).toBe(false);
  });
});
