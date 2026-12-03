const { createClient } = require('@supabase/supabase-js');
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const ORGANIZATION_ID = '211e1330-ad83-446d-941f-dcea48396798';

const PROPERTIES = {
  D: {
    id: '4f0f44eb-5169-4c67-9d09-325016125a8d',
    name: 'D Mafatlal Chambers ,',
    location: 'LP D wing',
    cameraDvr: 'DVR 16',
  },
  C: {
    id: '02d03fc9-5410-427e-9a54-2d1722f3f9e1',
    name: 'C Mafatlal Chambers ,',
    location: 'LP C wing',
    cameraDvr: 'DVR 17',
  },
  B: {
    id: '26ce410c-84b5-42fb-99b5-73d1236bab31',
    name: 'B Mafatlal Chambers ,',
    location: 'LP B wing',
    cameraDvr: 'DVR 8',
  },
};

const rowsToInsert = [];

for (const [key, prop] of Object.entries(PROPERTIES)) {
  // 1. Air Condition - Ductable
  rowsToInsert.push({
    organization_id: ORGANIZATION_ID,
    property_id: prop.id,
    si_no: '2',
    system_name: 'Air Condition',
    detail_name: 'Ductable',
    scope_of_work: 'Check Machine & jet pump sevice Indoor&Outdoo',
    frequency: 'Quarterly',
    vendor_name: 'Metro',
    location: prop.location,
    maker: 'Vendor',
    checker: 'Nilesh',
    planned_date: '2026-11-07',
    done_date: '2026-11-07',
    remark: 'Done',
    status: 'done',
  });

  // 2. Air Condition - Split
  rowsToInsert.push({
    organization_id: ORGANIZATION_ID,
    property_id: prop.id,
    si_no: '2',
    system_name: 'Air Condition',
    detail_name: 'Split',
    scope_of_work: 'Check Machine & jet pump sevice Indoor&Outdoo',
    frequency: 'Quarterly',
    vendor_name: 'Metro',
    location: prop.location,
    maker: 'Vendor',
    checker: 'Nilesh',
    planned_date: '2026-11-07',
    done_date: '2026-11-07',
    remark: 'Done',
    status: 'done',
  });

  // 3. Camera
  rowsToInsert.push({
    organization_id: ORGANIZATION_ID,
    property_id: prop.id,
    si_no: '5',
    system_name: 'Camera',
    detail_name: prop.cameraDvr,
    scope_of_work: 'Check camera is working & recording',
    frequency: 'Quarterly',
    vendor_name: 'Inhouse',
    location: prop.location,
    maker: 'Inhouse',
    checker: 'Rahul',
    planned_date: '2026-11-10',
    done_date: '2026-11-10',
    remark: 'Done',
    status: 'done',
  });
}

async function insertRecords() {
  console.log(`Inserting ${rowsToInsert.length} records into ppm_schedules...`);
  const { data, error } = await supabase
    .from('ppm_schedules')
    .insert(rowsToInsert)
    .select('id, property_id, system_name, detail_name, location, planned_date, done_date, status');

  if (error) {
    console.error('Insert error:', error);
    process.exit(1);
  }

  console.log('Successfully inserted records:');
  console.table(data);
}

insertRecords().catch(err => {
  console.error(err);
  process.exit(1);
});

