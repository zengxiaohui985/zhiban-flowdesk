/* User-supplied certificate samples, consistently de-identified.
 * Response arrays, dynamic object keys, types and empty values are preserved.
 * The source has no thumbnail bytes; SOPTPIC remains its original empty value. */
(() => {
  'use strict';
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const normalize = (value) => String(value == null ? '' : value).trim();
  const certificates = [
  {
    "certUuid": "SAMPLE-CERT-001",
    "catMainCode": "310105105000100",
    "certCode": "SAMPLE-CERT-NO-001",
    "certLabel": null,
    "makeDepart": "友谊路派出所",
    "makeDay": "2021-08-30",
    "businessCode": "上海市户口本",
    "catFormatCode": "00000000000000",
    "updateTime": 1630351536365,
    "fileType": "pdf",
    "status": "有效",
    "validStartDay": "2021-08-30",
    "validEndDay": null,
    "holderList": [
      {
        "type": "居民身份证",
        "code": "SAMPLE-ID-007",
        "name": "姓名已脱敏006",
        "level": "T"
      }
    ],
    "holderCodes": "SAMPLE-ID-008^SAMPLE-ID-009^SAMPLE-ID-010^SAMPLE-ID-011",
    "holderNames": "姓名已脱敏007^姓名已脱敏008^姓名已脱敏009^姓名已脱敏006"
  }
];
  const original = {
  "SHOUSEHOLDERTWO": "",
  "MAKEDAY": "2021-08-30 00:00:00",
  "SOPTPIC": "",
  "CATCODE": "310105105000100-00000000000000",
  "SMONTH": "**",
  "SYEAR": "****",
  "VALIDENDDAY": "",
  "SDATE": "**",
  "HOLDERCODE": "SAMPLE-ID-012,SAMPLE-ID-013,SAMPLE-ID-014,SAMPLE-ID-015",
  "SHOLDID": "SAMPLE-HOUSEHOLD-001",
  "VALIDSTARTDAY": "2021-08-30 00:00:00",
  "STYPE": "非农家庭户口",
  "SADDR": "地址已脱敏007",
  "SNO": "",
  "HOLDERTYPE": "居民身份证,居民身份证,居民身份证,居民身份证",
  "CERTCODE": "SAMPLE-CERT-NO-001",
  "MAKEDEPART": "友谊路派出所",
  "HOLDERNAME": "姓名已脱敏007,姓名已脱敏008,姓名已脱敏009,姓名已脱敏006",
  "EXTENDDATA": {
    "ZZBD": [
      {
        "BDHDZZ": "",
        "CBRQZ": "",
        "BDRQ": ""
      }
    ],
    "CZRK": [
      {
        "XX": "B型",
        "HYZK": "有配偶",
        "FWCS": "单位已脱敏003",
        "XB": "女性",
        "DJSX": [
          {
            "BGGZH": "",
            "CBRQZ": "",
            "XM": "",
            "BDRQ": ""
          }
        ],
        "HZHYHZGX": "户主",
        "MZ": "汉族",
        "SFZJBH": "SAMPLE-ID-016",
        "CSRQ": "****年**月**日",
        "BSXQTZZ": "",
        "HSYHDQLBZ": "地址已脱敏008",
        "SG": "155",
        "XM": "姓名已脱敏007",
        "CSD": "上海市",
        "CYM": "",
        "BYZK": "未服兵役",
        "HB": "非农家庭户口",
        "WHCD": "初中",
        "HSYHDQLBS": "",
        "ZJXY": "无宗教信仰",
        "JG": "浙江省宁波市",
        "ZY": "工人"
      },
      {
        "XX": "",
        "HYZK": "有配偶",
        "FWCS": "单位已脱敏004",
        "XB": "女性",
        "DJSX": [
          {
            "BGGZH": "",
            "CBRQZ": "",
            "XM": "",
            "BDRQ": ""
          }
        ],
        "HZHYHZGX": "儿媳",
        "MZ": "汉族",
        "SFZJBH": "SAMPLE-ID-017",
        "CSRQ": "****年**月**日",
        "BSXQTZZ": "地址已脱敏009",
        "HSYHDQLBZ": "地址已脱敏010",
        "SG": "166",
        "XM": "姓名已脱敏008",
        "CSD": "安徽省庐江县",
        "CYM": "",
        "BYZK": "",
        "HB": "非农家庭户口",
        "WHCD": "大学本科",
        "HSYHDQLBS": "地址已脱敏011",
        "ZJXY": "",
        "JG": "安徽省庐江县",
        "ZY": "职员"
      },
      {
        "XX": "",
        "HYZK": "未婚",
        "FWCS": "",
        "XB": "男性",
        "DJSX": [
          {
            "BGGZH": "",
            "CBRQZ": "",
            "XM": "",
            "BDRQ": ""
          }
        ],
        "HZHYHZGX": "孙子",
        "MZ": "汉族",
        "SFZJBH": "SAMPLE-ID-018",
        "CSRQ": "****年**月**日",
        "BSXQTZZ": "",
        "HSYHDQLBZ": "地址已脱敏012",
        "SG": "",
        "XM": "姓名已脱敏009",
        "CSD": "上海市宝山区",
        "CYM": "",
        "BYZK": "未服兵役",
        "HB": "非农家庭户口",
        "WHCD": "学龄前儿童",
        "HSYHDQLBS": "地址已脱敏013",
        "ZJXY": "",
        "JG": "江西省婺源县",
        "ZY": ""
      },
      {
        "XX": "",
        "HYZK": "有配偶",
        "FWCS": "单位已脱敏005",
        "XB": "男性",
        "DJSX": [
          {
            "BGGZH": "",
            "CBRQZ": "",
            "XM": "",
            "BDRQ": ""
          }
        ],
        "HZHYHZGX": "子",
        "MZ": "汉族",
        "SFZJBH": "SAMPLE-ID-019",
        "CSRQ": "****年**月**日",
        "BSXQTZZ": "",
        "HSYHDQLBZ": "地址已脱敏012",
        "SG": "173",
        "XM": "姓名已脱敏010",
        "CSD": "上海市",
        "CYM": "",
        "BYZK": "未服兵役",
        "HB": "非农家庭户口",
        "WHCD": "上初中",
        "HSYHDQLBS": "",
        "ZJXY": "无宗教信仰",
        "JG": "江西省婺源县",
        "ZY": "学生"
      }
    ]
  },
  "SHOUSEHOLDERONE": "姓名已脱敏007"
};
  const defaults = Object.freeze({
  "holderCode": "SAMPLE-ID-006",
  "catMainCode": "310105105000100"
});
  const metadata = Object.freeze({
  "source": "用户提供的成功响应（已脱敏）",
  "thumbnailAvailable": false,
  "certificateCount": 1,
  "originalAvailableCertUuids": [
    "SAMPLE-CERT-001"
  ],
  "householdMemberCount": 4
});

  window.CertificateFixtures = Object.freeze({
    defaults,
    metadata,
    query({ holderCode = '', catMainCode = '' } = {}) {
      if (normalize(holderCode) !== defaults.holderCode) return [];
      const selectedType = normalize(catMainCode);
      return !selectedType || selectedType === defaults.catMainCode ? clone(certificates) : [];
    },
    original(certUuid) {
      if (!metadata.originalAvailableCertUuids.includes(normalize(certUuid))) {
        throw new Error('未提供该证照的照面样例');
      }
      return clone(original);
    },
  });
})();
