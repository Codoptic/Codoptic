import { expect, it } from 'vitest';
import { classifyProviderError, plainMessage } from '../providers';

it('says what a provider said without the raw answer, which can name the account', () => {
  expect(plainMessage(new Error('400 Bad Request: {"error":{"message":"No models provided","code":400},"user_id":"user_x"}'))).toBe('No models provided');
  expect(plainMessage(new Error('500 Oops: {"user_id":"user_x"'))).toBe('500 Oops');
  expect(classifyProviderError(Object.assign(new Error('No models provided'), { status: 400 }))).toBe('unknown_model');
});
