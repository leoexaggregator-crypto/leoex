import { describe, expect, it } from 'vitest';
import { normaliseText, rankSellers, sellerRank, type SellerSearchRow } from './seller-search.js';

const seller = (id: number, businessName: string, ownerName: string, phone = '0770000000', email: string | null = null): SellerSearchRow =>
  ({ id, businessName, ownerName, phone, email });

// Spellings, spacing and capitals exactly as the shops typed them.
const SHOPS: SellerSearchRow[] = [
  seller(19, 'Lak Hiru Marketing', 'Aluth Patabendige Pradeep Lakmal'),
  seller(28, 'Lanka  foods', 'Gamage don sunil sampath mello'),
  seller(31, 'Denuwan motaers', 'Thaminda priyantha'),
  seller(37, 'Hiru mobile', 'Nirosha weraduwage', '0771234567', 'hirumobile@example.com'),
  seller(38, 'Krishmobile', 'D.m krishantha chinthaka senavirathna'),
  seller(51, 'Pathirana  commiunication', 'P.samantha  upali  pathirana'),
  seller(60, 'Hiru grocery', 'J.c.j kumara', '+94712223334'),
  seller(62, 'Mindu communication', 'Galappaththige NADEESHA DAMAYANTHI'),
  seller(67, 'D S stors amunumulle', 'W. M. Dilani Shanika'),
  seller(70, 'R&B Entertainment', 'Hetti Arachchige Chathura Pradeep Kumara Ranathunga'),
  seller(79, 'House', 'P.Nilani rupika'),
  seller(90, 'Kurulu stores', 'Ramodya sathsarani gunarathna'),
  seller(200, 'Sunrise Traders', 'Hiru Fernando'),
];

const names = (term: string) => rankSellers(SHOPS, term).map((id) => SHOPS.find((s) => s.id === id)!.businessName);

describe('normaliseText', () => {
  it('folds case, punctuation and repeated spaces', () => {
    expect(normaliseText('  Pathirana  Commiunication ')).toBe('pathirana commiunication');
    expect(normaliseText('R&B Entertainment')).toBe('r b entertainment');
    expect(normaliseText(null)).toBe('');
  });
});

describe('rankSellers', () => {
  it('puts the business name above an owner who carries the same word', () => {
    expect(names('hiru')).toEqual(['Hiru mobile', 'Hiru grocery', 'Lak Hiru Marketing', 'Sunrise Traders']);
  });

  it('finds a name stored with two spaces from a search typed with one', () => {
    expect(names('Lanka foods')).toEqual(['Lanka  foods']);
    expect(names('pathirana commiunication')).toEqual(['Pathirana  commiunication']);
  });

  it('does not care about word order', () => {
    expect(names('mobile hiru')).toEqual(['Hiru mobile']);
  });

  it('does not care where the spaces or the punctuation are', () => {
    expect(names('krish mobile')).toEqual(['Krishmobile']);
    expect(names('hirumobile')[0]).toBe('Hiru mobile');
    expect(names('r&b')).toEqual(['R&B Entertainment']);
    expect(names('RB entertainment')).toEqual(['R&B Entertainment']);
  });

  it('ranks the exact name first, then names that start with it', () => {
    expect(sellerRank(SHOPS[10]!, 'house')).toBe(0);
    expect(sellerRank(SHOPS[3]!, 'hiru')).toBe(1);
    expect(sellerRank(SHOPS[0]!, 'hiru')).toBe(2);
    expect(sellerRank(SHOPS[12]!, 'hiru')).toBe(4);
  });

  it('matches a word spread across the business and the owner', () => {
    expect(names('hiru nirosha')).toEqual(['Hiru mobile']);
  });

  it('forgives the spelling the shop used, and lists those last', () => {
    expect(names('communication')).toEqual(['Mindu communication', 'Pathirana  commiunication']);
    expect(names('stores')).toEqual(['Kurulu stores', 'D S stors amunumulle']);
    expect(names('denuwan moters')).toEqual(['Denuwan motaers']);
  });

  it('does not forgive short words', () => {
    expect(names('hiro')).toEqual([]);
    expect(names('lak')).toEqual(['Lak Hiru Marketing']);
  });

  it('finds a phone in any of the shapes people type', () => {
    for (const typed of ['0771234567', '+94771234567', '077 123 4567', '771234567', '1234567']) {
      expect(names(typed)).toEqual(['Hiru mobile']);
    }
    expect(names('0712223334')).toEqual(['Hiru grocery']);
  });

  it('finds an email', () => {
    expect(names('hirumobile@example.com')).toEqual(['Hiru mobile']);
  });

  it('returns nothing for nothing', () => {
    expect(names('')).toEqual([]);
    expect(names('   ')).toEqual([]);
    expect(names('zzzzzz')).toEqual([]);
  });
});
