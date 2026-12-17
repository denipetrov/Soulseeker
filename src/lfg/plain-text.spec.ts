import { describe, expect, it } from 'vitest';

import { cleanPlainText, discordInviteSchema, plainTextSchema } from './plain-text.js';

describe('cleanPlainText', () => {
  it('removes invisible, control and bidi characters, and tidies whitespace', () => {
    expect(cleanPlainText('  a​b‮c\u0007d﻿  ')).toBe('abcd');
    expect(cleanPlainText('one\r\ntwo\tthree \n\n\n\nfour')).toBe('one\ntwo three\n\nfour');
  });

  it('normalises to NFC', () => {
    expect(cleanPlainText('Zéph')).toBe('Zéph');
  });
});

describe('plainTextSchema', () => {
  const schema = plainTextSchema(20);

  it.each([
    '<script>alert(1)</script>',
    'hi <img src=x onerror=alert(1)>',
    '<!-- x',
    '< a href="x">',
    'click javascript:alert(1)',
    'data:text/html,x',
  ])('refuses %j', (text) => {
    expect(schema.safeParse(text).success).toBe(false);
  });

  it('keeps plain text with angle brackets that are not markup', () => {
    expect(schema.parse('3 < 4 and <3')).toBe('3 < 4 and <3');
  });

  it('measures the cleaned text, and requires some', () => {
    expect(schema.safeParse('a'.repeat(21)).success).toBe(false);
    expect(schema.safeParse(` ${'a'.repeat(20)} `).success).toBe(true);
    expect(schema.safeParse(' ​ ').success).toBe(false);
    expect(plainTextSchema(20, 0).parse('  ')).toBe('');
  });
});

describe('discordInviteSchema', () => {
  it.each([
    ['https://discord.gg/abc123', 'https://discord.gg/abc123'],
    ['https://discord.com/invite/abc-123/', 'https://discord.gg/abc-123'],
    ['https://www.discordapp.com/invite/Abc', 'https://discord.gg/Abc'],
  ])('answers %s as %s', (input, output) => {
    expect(discordInviteSchema.parse(input)).toBe(output);
  });

  it.each([
    'http://discord.gg/abc',
    'https://discord.gg.evil.com/abc',
    'https://evil.com/discord.gg/abc',
    'https://discord.gg/abc?x=<script>',
    'javascript:alert(1)',
  ])('refuses %s', (input) => {
    expect(discordInviteSchema.safeParse(input).success).toBe(false);
  });
});
