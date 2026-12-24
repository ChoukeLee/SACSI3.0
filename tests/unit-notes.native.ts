import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { installApplicationRebuild } from "./helpers/application-rebuild";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";

let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
let db: pg.Client;
let project: string;
beforeAll(async () => {
  cluster = await createNativePaymentPostgres(); db = await cluster.connect();
  await installApplicationRebuild(db);
  project=randomUUID();
  await db.query("insert into public.projects(id,code,display_name) values($1,'SACSI','Synthetic')",[project]);
},45_000);
afterAll(async()=>{await cluster?.close();});
async function seed(status='leased',role='admin',notes:string|null=null,projectId=project){
 await db.query("reset role"); await db.query("select set_config('request.jwt.claims','{}',false)");
 const actor=randomUUID(),building=randomUUID(),unit=randomUUID();
 await db.query("insert into auth.users(id,email) values($1,$2)",[actor,actor+'@test.invalid']);
 await db.query("insert into public.user_profiles(id,role,display_name) values($1,$2,'Synthetic')",[actor,role]);
 await db.query("insert into public.buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",[building,projectId]);
 await db.query("insert into public.units(id,building_id,code,unit_no,floor_label,status,notes) values($1::uuid,$2,$1::text,'Test','1',$3,$4)",[unit,building,status,notes]);
 const before=(await db.query("select to_jsonb(u) row from public.units u where id=$1",[unit])).rows[0].row;
 await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:actor,role:'authenticated'})]);
 await db.query("set role authenticated");
 return {actor,unit,before};
}
async function save(unit:string,expected:string|null,notes:string|null,client=db){return (await client.query("select public.update_unit_notes_rpc($1,$2,$3) result",[unit,expected,notes])).rows[0].result;}
it.each(['leased','sold','available'])("adds, edits and clears notes on %s assets without changing business fields",async status=>{
 const f=await seed(status);
 expect(await save(f.unit,null,' 租客联系说明\n第二行 ')).toEqual({status:'saved',notes:'租客联系说明\n第二行'});
 expect(await save(f.unit,'租客联系说明\n第二行','买家后续说明')).toEqual({status:'saved',notes:'买家后续说明'});
 expect(await save(f.unit,'买家后续说明','  ')).toEqual({status:'saved',notes:null});
 await db.query('reset role');
 const current=(await db.query('select to_jsonb(u) row from public.units u where id=$1',[f.unit])).rows[0].row;
 expect(current).toEqual({...f.before,notes:null});
 const audits=(await db.query("select actor_id,before_data,after_data from public.audit_logs where entity_id=$1 and action='update_unit_notes' order by created_at,id",[f.unit])).rows;
 expect(audits).toHaveLength(3);expect(audits.every(a=>a.actor_id===f.actor)).toBe(true);
 expect(audits[0].before_data).toEqual({notes:null});expect(audits[2].after_data).toEqual({notes:null});
});
it('returns the latest note on stale input and makes identical retries a no-op',async()=>{
 const f=await seed('sold','admin','original');
 expect(await save(f.unit,'original','latest')).toEqual({status:'saved',notes:'latest'});
 expect(await save(f.unit,'original','overwrite')).toEqual({status:'conflict',notes:'latest'});
 expect(await save(f.unit,'latest','latest')).toEqual({status:'saved',notes:'latest'});
 await db.query('reset role');
 expect((await db.query("select count(*)::int n from public.audit_logs where entity_id=$1 and action='update_unit_notes'",[f.unit])).rows[0].n).toBe(1);
});
it.each(['boss','finance','rental_sales','front_desk'])('rejects %s without asset write permission',async role=>{
 const f=await seed('sold',role);await expect(save(f.unit,null,'denied')).rejects.toThrow('unitNotesDenied');
});
it('rejects anonymous calls and oversized content',async()=>{
 const f=await seed();await expect(save(f.unit,null,'字'.repeat(4001))).rejects.toThrow('unitNotesInvalid');
 await db.query('reset role');await db.query('set role anon');await expect(save(f.unit,null,'denied')).rejects.toThrow('permission denied');
});
it('does not open notes on a retired or other project',async()=>{
 await db.query('reset role');const other=randomUUID();
 await db.query("insert into public.projects(id,code,display_name) values($1,'CIMAC','Synthetic retired')",[other]);
 const f=await seed('sold','admin',null,other);await expect(save(f.unit,null,'denied')).rejects.toThrow('unitNotesDenied');
});
it('serializes two editors and returns a conflict instead of losing a note',async()=>{
 const f=await seed('leased','admin','initial');const other=await cluster.connect();
 try{
  await other.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:f.actor,role:'authenticated'})]);await other.query('set role authenticated');
  await db.query('begin');expect((await save(f.unit,'initial','first')).status).toBe('saved');
  const pending=save(f.unit,'initial','second',other);await db.query('commit');
  expect(await pending).toEqual({status:'conflict',notes:'first'});
 }finally{await other.end();}
});
