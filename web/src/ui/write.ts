// P3-U.5 (docs/migration-plan.md «P3-U: PR plan»): سبب منع الكتابة في الشاشة، يضعه الهيكل (القراءة فقط) أو بوابة الميزة (ليست في الباقة).
// نص فارغ: الكتابة مسموحة. وزر الكتابة (Button بـ write) يقرؤه فيتعطّل ويحمل السبب، والخادم يبقى الحكم.
import { createContext } from 'react';

export const WriteCtx = createContext<string>('');
