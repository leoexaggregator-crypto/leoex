import { describe, expect, it } from 'vitest';
import { matchTown, townKey } from './town-match.js';

const towns = [
  { id: 80, name: 'Ratnapura', district: 'Ratnapura' },
  { id: 9, name: 'Kegalle', district: 'Kegalle' },
  { id: 12, name: 'Puttalam', district: 'Puttalam' },
  { id: 5, name: 'Kurunegala', district: 'Kurunegala' },
  { id: 30, name: 'Wattala', district: 'Gampaha' },
  { id: 1, name: 'Colombo 1', district: 'Colombo' },
  { id: 3, name: 'Colombo 3', district: 'Colombo' },
  { id: 11, name: 'Colombo 11', district: 'Colombo' },
  { id: 13, name: 'Colombo 13', district: 'Colombo' },
  { id: 97, name: 'Karativu', district: 'Ampara' },
  { id: 1637, name: 'Karathivu', district: 'Puttalam' },
  { id: 40, name: 'Galle', district: 'Galle' },
  { id: 41, name: 'Kandy', district: 'Kandy' },
  { id: 70, name: 'Nuwara Eliya', district: 'Nuwara Eliya' },
];

describe('townKey', () => {
  it('folds the counter spellings onto the list spelling', () => {
    expect(townKey('rathnapura')).toBe(townKey('Ratnapura'));
    expect(townKey('Kegalla')).toBe(townKey('Kegalle'));
    expect(townKey('Puththalama')).toBe(townKey('Puttalam'));
    expect(townKey('Vattala')).toBe(townKey('Wattala'));
    expect(townKey('Nuwaraeliya')).toBe(townKey('Nuwara Eliya'));
  });
  it('keeps numbered towns apart', () => {
    expect(townKey('Colombo 03')).toBe(townKey('Colombo 3'));
    expect(townKey('Colombo 1')).not.toBe(townKey('Colombo 11'));
    expect(townKey('Colombo 3')).not.toBe(townKey('Colombo 13'));
    expect(townKey('Colombo')).not.toBe(townKey('Colombo 1'));
  });
});

describe('matchTown', () => {
  it('picks the one town every pending draft so far was missing', () => {
    expect(matchTown('rathnapura', towns).town?.id).toBe(80);
    expect(matchTown('Rathnapura', towns).town?.id).toBe(80);
    expect(matchTown('Kegalla', towns).town?.id).toBe(9);
    expect(matchTown('Puththalama', towns).town?.id).toBe(12);
  });
  it('reads the picker label with its district suffix', () => {
    expect(matchTown('Kandy — Kandy', towns).town?.id).toBe(41);
  });
  it('prefers an exact name over a folded one', () => {
    expect(matchTown('Karathivu', towns).town?.id).toBe(1637);
    expect(matchTown('karativu', towns).town?.id).toBe(97);
  });
  it('never picks between two towns that fold together', () => {
    const m = matchTown('Karaththivu', towns);
    expect(m.town).toBeNull();
    expect(m.suggestions.map((t) => t.id).sort((a, b) => a - b)).toEqual([97, 1637]);
  });
  it('suggests near spellings without choosing one', () => {
    const m = matchTown('Kurunagala', towns);
    expect(m.town).toBeNull();
    expect(m.suggestions[0]?.id).toBe(5);
  });
  it('stays quiet on short or unknown text', () => {
    expect(matchTown('x', towns)).toEqual({ town: null, suggestions: [] });
    expect(matchTown('Gal', towns).town).toBeNull();
    expect(matchTown('Zzzzzzz', towns).suggestions).toEqual([]);
  });
});
