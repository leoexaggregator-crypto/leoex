/**
 * Destination countries for international delivery.
 *
 *   npx tsx apps/api/prisma/seed-countries.ts
 *
 * Idempotent. Countries are created active so they appear in the
 * international rate matrix straight away; switch any off on /admin/countries.
 * A country with no rate on a carrier's card is simply unquotable — active
 * only means "offer it".
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const COUNTRIES: [string, string, string, string, string][] = [
  // iso2, iso3, name, currency, dial code
  ['AE', 'ARE', 'United Arab Emirates', 'AED', '+971'], ['AU', 'AUS', 'Australia', 'AUD', '+61'], ['BD', 'BGD', 'Bangladesh', 'BDT', '+880'],
  ['BH', 'BHR', 'Bahrain', 'BHD', '+973'], ['CA', 'CAN', 'Canada', 'CAD', '+1'], ['CH', 'CHE', 'Switzerland', 'CHF', '+41'],
  ['CN', 'CHN', 'China', 'CNY', '+86'], ['DE', 'DEU', 'Germany', 'EUR', '+49'], ['DK', 'DNK', 'Denmark', 'DKK', '+45'],
  ['ES', 'ESP', 'Spain', 'EUR', '+34'], ['FR', 'FRA', 'France', 'EUR', '+33'], ['GB', 'GBR', 'United Kingdom', 'GBP', '+44'],
  ['HK', 'HKG', 'Hong Kong', 'HKD', '+852'], ['ID', 'IDN', 'Indonesia', 'IDR', '+62'], ['IE', 'IRL', 'Ireland', 'EUR', '+353'],
  ['IN', 'IND', 'India', 'INR', '+91'], ['IT', 'ITA', 'Italy', 'EUR', '+39'], ['JP', 'JPN', 'Japan', 'JPY', '+81'],
  ['KR', 'KOR', 'South Korea', 'KRW', '+82'], ['KW', 'KWT', 'Kuwait', 'KWD', '+965'], ['MV', 'MDV', 'Maldives', 'MVR', '+960'],
  ['MY', 'MYS', 'Malaysia', 'MYR', '+60'], ['NL', 'NLD', 'Netherlands', 'EUR', '+31'], ['NO', 'NOR', 'Norway', 'NOK', '+47'],
  ['NP', 'NPL', 'Nepal', 'NPR', '+977'], ['NZ', 'NZL', 'New Zealand', 'NZD', '+64'], ['OM', 'OMN', 'Oman', 'OMR', '+968'],
  ['PH', 'PHL', 'Philippines', 'PHP', '+63'], ['PK', 'PAK', 'Pakistan', 'PKR', '+92'], ['QA', 'QAT', 'Qatar', 'QAR', '+974'],
  ['SA', 'SAU', 'Saudi Arabia', 'SAR', '+966'], ['SE', 'SWE', 'Sweden', 'SEK', '+46'], ['SG', 'SGP', 'Singapore', 'SGD', '+65'],
  ['TH', 'THA', 'Thailand', 'THB', '+66'], ['TR', 'TUR', 'Türkiye', 'TRY', '+90'], ['US', 'USA', 'United States', 'USD', '+1'],
  ['VN', 'VNM', 'Vietnam', 'VND', '+84'], ['ZA', 'ZAF', 'South Africa', 'ZAR', '+27'], ['AT', 'AUT', 'Austria', 'EUR', '+43'],
  ['BE', 'BEL', 'Belgium', 'EUR', '+32'], ['PL', 'POL', 'Poland', 'PLN', '+48'], ['PT', 'PRT', 'Portugal', 'EUR', '+351'],
  ['FI', 'FIN', 'Finland', 'EUR', '+358'], ['CZ', 'CZE', 'Czechia', 'CZK', '+420'], ['IL', 'ISR', 'Israel', 'ILS', '+972'],
  ['EG', 'EGY', 'Egypt', 'EGP', '+20'], ['KE', 'KEN', 'Kenya', 'KES', '+254'], ['NG', 'NGA', 'Nigeria', 'NGN', '+234'],
  ['BR', 'BRA', 'Brazil', 'BRL', '+55'], ['MX', 'MEX', 'Mexico', 'MXN', '+52'], ['TW', 'TWN', 'Taiwan', 'TWD', '+886'],
  ['MM', 'MMR', 'Myanmar', 'MMK', '+95'], ['KH', 'KHM', 'Cambodia', 'KHR', '+855'], ['LB', 'LBN', 'Lebanon', 'LBP', '+961'],
  ['JO', 'JOR', 'Jordan', 'JOD', '+962'], ['RU', 'RUS', 'Russia', 'RUB', '+7'], ['UA', 'UKR', 'Ukraine', 'UAH', '+380'],
];

async function main() {
  let created = 0;
  for (const [iso2, iso3, name, currency, dialCode] of COUNTRIES) {
    const existing = await prisma.country.findUnique({ where: { iso2 } });
    if (existing) continue;
    await prisma.country.create({ data: { iso2, iso3, name, currency, dialCode, isActive: true, timezone: 'UTC' } });
    created++;
  }
  console.log(`${created} countries added (${COUNTRIES.length} in list).`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
