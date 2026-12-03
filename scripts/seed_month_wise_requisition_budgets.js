/**
 * Seed month-wise property_monthly_requisition_budgets from FY 2026-27 sheet.
 * Prerequisite: apply supabase/migrations/20261201000001_month_wise_property_requisition_budgets.sql
 *
 * Run:
 *   NODE_PATH=d:/Projects/saas_one/node_modules node scripts/seed_month_wise_requisition_budgets.js
 */
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');

const envPath = fs.existsSync('.env') ? '.env' : 'd:/Projects/saas_one/.env';
const env = fs.readFileSync(envPath, 'utf8');
const getEnv = (k) => {
  const m = env.match(new RegExp('^' + k + '=(.*)$', 'm'));
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
};

const sb = createClient(getEnv('NEXT_PUBLIC_SUPABASE_URL'), getEnv('SUPABASE_SERVICE_ROLE_KEY'));
const ORG_ID = '211e1330-ad83-446d-941f-dcea48396798';

// FY 2026-27 periods: Apr 2026 (4,2026) .. Mar 2027 (3,2027)
const FY_PERIODS = [
  [4, 2026], [5, 2026], [6, 2026], [7, 2026], [8, 2026], [9, 2026],
  [10, 2026], [11, 2026], [12, 2026], [1, 2027], [2, 2027], [3, 2027],
];

const constMonths = (hk, bev, periods = FY_PERIODS) =>
  periods.map(([m, y]) => ({ m, y, hk, bev }));

const SITES = [
  {
    property_id: 'f9f503ad-ec60-470a-87fa-d45a45b9b237',
    floor_tag: '7th Floor',
    site_name: 'Rabale 7th Floor',
    months: constMonths(63000, 38456),
  },
  {
    property_id: 'f9f503ad-ec60-470a-87fa-d45a45b9b237',
    floor_tag: '2nd Floor',
    site_name: 'Rabale 2nd Floor',
    months: constMonths(68000, 35750),
  },
  {
    property_id: '1b83117c-e0c4-429b-a612-3f3f8f9e8f1e',
    floor_tag: 'All Floors',
    site_name: 'RUPA SOLITAIRE',
    months: [
      { m: 4, y: 2026, hk: 5000, bev: 3000 },
      { m: 5, y: 2026, hk: 5000, bev: 3000 },
      { m: 6, y: 2026, hk: 10000, bev: 6000 },
      { m: 7, y: 2026, hk: 15000, bev: 6000 },
      { m: 8, y: 2026, hk: 23000, bev: 6000 },
      ...constMonths(23000, 11000, [[9,2026],[10,2026],[11,2026],[12,2026],[1,2027],[2,2027],[3,2027]]),
    ],
  },
  {
    property_id: '2d4d1265-c482-4ff2-97c1-dcb4ca87e109',
    floor_tag: 'All Floors',
    site_name: 'Mafatlal Chambers , A wing',
    months: constMonths(72000, 78680),
  },
  {
    property_id: '26ce410c-84b5-42fb-99b5-73d1236bab31',
    floor_tag: 'All Floors',
    site_name: 'Mafatlal Chambers , B wing',
    months: [
      { m: 4, y: 2026, hk: 43000, bev: 24255 },
      { m: 5, y: 2026, hk: 45000, bev: 24255 },
      { m: 6, y: 2026, hk: 15000, bev: 24255 },
      ...constMonths(45000, 24255, [[7,2026],[8,2026],[9,2026],[10,2026],[11,2026],[12,2026],[1,2027],[2,2027],[3,2027]]),
    ],
  },
  {
    property_id: '02d03fc9-5410-427e-9a54-2d1722f3f9e1',
    floor_tag: 'All Floors',
    site_name: 'Mafatlal Chambers , C wing',
    months: constMonths(55000, 60000, [[6,2026],[7,2026],[8,2026],[9,2026],[10,2026],[11,2026],[12,2026],[1,2027],[2,2027],[3,2027]]),
  },
  {
    property_id: '4f0f44eb-5169-4c67-9d09-325016125a8d',
    floor_tag: 'All Floors',
    site_name: 'Mafatlal Chambers , D wing',
    months: constMonths(43000, 30492),
  },
  {
    property_id: 'bf345711-06fc-405f-b3a6-0a4888fff8b2',
    floor_tag: 'All Floors',
    site_name: 'ETPL Digitide',
    months: constMonths(100000, 103103),
  },
  {
    property_id: '79ba1aa5-bf91-4956-9dbe-ce9986790b53',
    floor_tag: 'All Floors',
    site_name: 'SS Plaza',
    months: constMonths(283000, 250000),
  },
  {
    property_id: '12f45b38-ba14-4696-9969-2f79fa9b9945',
    floor_tag: 'All Floors',
    site_name: 'AMR Altruist',
    months: constMonths(18500, 0),
  },
  {
    property_id: '1249bab4-86ae-4d0c-a99a-347125335125',
    floor_tag: 'All Floors',
    site_name: 'Noida',
    months: [
      { m: 4, y: 2026, hk: 8800, bev: 5000 },
      { m: 5, y: 2026, hk: 8800, bev: 5000 },
      { m: 6, y: 2026, hk: 8800, bev: 15000 },
      { m: 7, y: 2026, hk: 14000, bev: 15000 },
      { m: 8, y: 2026, hk: 14000, bev: 45000 },
      { m: 9, y: 2026, hk: 14000, bev: 45000 },
      { m: 10, y: 2026, hk: 26000, bev: 125000 },
      { m: 11, y: 2026, hk: 26000, bev: 125000 },
      { m: 12, y: 2026, hk: 38000, bev: 125000 },
      { m: 1, y: 2027, hk: 65000, bev: 195000 },
      { m: 2, y: 2027, hk: 65000, bev: 195000 },
      { m: 3, y: 2027, hk: 65000, bev: 195000 },
    ],
  },
  {
    property_id: '2e6aa55c-9378-447c-b326-d9cb79957968',
    floor_tag: 'All Floors',
    site_name: 'Mahindra Finance - Delhi',
    months: [
      { m: 4, y: 2026, hk: 15000, bev: 25883 },
      { m: 5, y: 2026, hk: 15000, bev: 25883 },
      ...constMonths(9500, 25883, [[6,2026],[7,2026],[8,2026],[9,2026],[10,2026],[11,2026],[12,2026],[1,2027],[2,2027],[3,2027]]),
    ],
  },
  {
    property_id: '0f674e41-e94a-4ac0-8a88-fd1dffccd81a',
    floor_tag: 'All Floors',
    site_name: 'Indore',
    months: constMonths(33000, 0),
  },
  {
    property_id: '0c0cae9c-6d11-47e5-866f-d55d76b73327',
    floor_tag: 'All Floors',
    site_name: 'Bajaj Kolkata',
    months: constMonths(3500, 7875),
  },
  {
    property_id: '7d0c1c03-7fdf-443c-b3d7-ff87e2c64a29',
    floor_tag: 'All Floors',
    site_name: 'MyGate',
    months: constMonths(6350, 14286),
  },
  {
    property_id: 'abe416ca-a3b9-4f90-a736-03161d67937c',
    floor_tag: 'All Floors',
    site_name: '3i Cresent',
    months: constMonths(22000, 17889),
  },
];

(async () => {
  const now = new Date().toISOString();
  const rows = [];
  for (const s of SITES) {
    for (const p of s.months) {
      rows.push({
        organization_id: ORG_ID,
        property_id: s.property_id,
        floor_tag: s.floor_tag,
        budget_month: p.m,
        budget_year: p.y,
        site_name: s.site_name,
        hk_budget: p.hk,
        beverage_budget: p.bev,
        total_budget: p.hk + p.bev,
        is_active: true,
        updated_at: now,
      });
    }
  }

  const { data, error } = await sb
    .from('property_monthly_requisition_budgets')
    .upsert(rows, { onConflict: 'organization_id,property_id,floor_tag,budget_year,budget_month' })
    .select('id');

  if (error) {
    console.error('Seed failed:', error);
    process.exit(1);
  }
  console.log(`Seeded/updated ${data.length} month-wise budget rows across ${SITES.length} sites.`);
})();
