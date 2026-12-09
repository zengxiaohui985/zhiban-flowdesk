import { readFileSync } from 'node:fs';
import { AppError } from './errors.ts';
import { caseRecordSchema, materialSchema, bookDataSchema, certificateSchema, recordSchema } from '@zhiban/contracts';
import type { BookInput, CertInput, CaseResult } from '@zhiban/contracts';
const source = JSON.parse(readFileSync(new URL('../samples/user-samples.json', import.meta.url), 'utf8'));
export const sampleDefaults = { applyNo: source.caseDefaults.applyNo as string, targetNo: source.caseDefaults.targetNo as string, holderCode: source.certificateDefaults.holderCode as string, catMainCode: source.certificateDefaults.catMainCode as string };
export const sampleMetadata = { detailApplyNos: source.caseMetadata.availableDetailApplyNos as string[], pageSize: 50 };
const clone = <T>(value: T): T => structuredClone(value);
const unavailable = () => new AppError('SAMPLE_UNAVAILABLE', '当前案例未包含这组查询结果', 404);
export const sampleService = {
  async caseQuery(applyNo: string): Promise<CaseResult> {
    if (applyNo !== sampleDefaults.applyNo) throw unavailable();
    return { applyNo, records: { status: 'ready', data: caseRecordSchema.array().parse(clone(source.detail.data)) }, materials: { status: 'ready', data: materialSchema.array().parse(clone(source.materials.data)) } };
  },
  async book(input: BookInput) { if (input.targetNo !== sampleDefaults.targetNo || input.pageNo !== 1 || input.pageSize !== 50) throw unavailable(); return bookDataSchema.parse(clone(source.book.data)); },
  async certificates(input: CertInput) { if (input.holderKind !== 'person' || input.holderCode !== sampleDefaults.holderCode) throw unavailable(); return certificateSchema.array().parse(clone(source.certificates)).filter(record => !input.catMainCode || record.catMainCode === input.catMainCode); },
  async original(certUuid: string) { if (!source.originals[certUuid]) throw unavailable(); return recordSchema.parse(clone(source.originals[certUuid])); },
  async thumbnail() { throw new AppError('SAMPLE_FILE_MISSING', '案例未附缩略图文件', 404); },
  async materialFile() { throw new AppError('SAMPLE_FILE_MISSING', '案例未附材料文件', 404); },
};
