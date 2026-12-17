import { describe, expect, it } from 'vitest';

import type { Role, WantedSpec } from './lfg.types.js';
import { wantsPlayer } from './wanted.js';

const wanted = (roles: Role[], specs: WantedSpec[] = []) => ({ roles, specs });

describe('wantsPlayer', () => {
  it('matches a class only through a spec that fills a wanted role', () => {
    const healer = wanted(['healer']);

    expect(wantsPlayer(healer, { class: 'deathknight' })).toBe(false);
    expect(wantsPlayer(healer, { class: 'priest' })).toBe(true);
    expect(wantsPlayer(healer, { class: 'priest', spec: 'shadow' })).toBe(false);
    expect(wantsPlayer(healer, { class: 'priest', spec: 'discipline' })).toBe(true);
  });

  it('keeps to the classes and specs a listing names', () => {
    const rogues = wanted([], [{ class: 'rogue', spec: null }]);
    const disc = wanted([], [{ class: 'priest', spec: 'discipline' }]);

    expect(wantsPlayer(rogues, { class: 'rogue', spec: 'subtlety' })).toBe(true);
    expect(wantsPlayer(rogues, { class: 'mage' })).toBe(false);
    expect(wantsPlayer(disc, { class: 'priest' })).toBe(true);
    expect(wantsPlayer(disc, { class: 'priest', spec: 'holy' })).toBe(false);
  });

  it('takes roles and specs as separate wishes: "a healer, and a fire mage"', () => {
    const arena = wanted(['healer'], [{ class: 'mage', spec: 'fire' }]);

    expect(wantsPlayer(arena, { class: 'mage' })).toBe(true);
    expect(wantsPlayer(arena, { class: 'mage', spec: 'fire' })).toBe(true);
    expect(wantsPlayer(arena, { class: 'mage', spec: 'frost' })).toBe(false);
    expect(wantsPlayer(arena, { class: 'priest', spec: 'discipline' })).toBe(true);
    expect(wantsPlayer(arena, { class: 'deathknight' })).toBe(false);
    expect(wantsPlayer(arena, { role: 'healer' })).toBe(true);
    expect(wantsPlayer(arena, { role: 'dps' })).toBe(true);
    expect(wantsPlayer(arena, { role: 'tank' })).toBe(false);
    expect(wantsPlayer(arena, { class: 'mage', role: 'healer' })).toBe(false);
  });

  it('compares a role with the roles named, or with the named classes’ specs', () => {
    expect(wantsPlayer(wanted([]), { role: 'tank' })).toBe(true);
    expect(wantsPlayer(wanted(['dps']), { role: 'tank' })).toBe(false);
    expect(wantsPlayer(wanted([], [{ class: 'rogue', spec: null }]), { role: 'tank' })).toBe(false);
    expect(wantsPlayer(wanted([], [{ class: 'druid', spec: null }]), { role: 'tank' })).toBe(true);
  });

  it('takes class and role together', () => {
    expect(wantsPlayer(wanted([]), { class: 'rogue', role: 'healer' })).toBe(false);
    expect(wantsPlayer(wanted([]), { class: 'paladin', role: 'healer' })).toBe(true);
    expect(wantsPlayer(wanted(['tank', 'healer']), { class: 'paladin', role: 'dps' })).toBe(false);
  });

  it('takes anyone when nothing is asked or wanted', () => {
    expect(wantsPlayer(wanted([]), {})).toBe(true);
    expect(wantsPlayer(wanted(['healer']), {})).toBe(true);
  });
});
