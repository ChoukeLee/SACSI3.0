import { randomUUID } from "node:crypto";
import type pg from "pg";
import { beforeAll,afterAll,it,expect } from "vitest";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild } from "./helpers/application-rebuild";
let cluster:Awaited<ReturnType<typeof createNativePaymentPostgres>>,db:pg.Client;
beforeAll(async()=>{cluster=await createNativePaymentPostgres();db=await cluster.connect();await installApplicationRebuild(db);},60000);
afterAll(async()=>{await cluster?.close();});
async function login(id:string,client=db){await client.query('reset role');await client.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id,role:'authenticated'})]);await client.query('set role authenticated');}
async function seed(){
 await db.query('reset role');await db.query("select set_config('request.jwt.claims','{}',false)");
 const f={actor:randomUUID(),unit:randomUUID(),building:randomUUID(),customer:randomUUID(),contract:randomUUID(),payments:[randomUUID(),randomUUID()],bills:[randomUUID(),randomUUID(),randomUUID()]};
 await db.query('insert into auth.users(id) values($1)',[f.actor]);await db.query("insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic')",[f.actor]);
 const p=await db.query("insert into projects(code,display_name) values('SACSI','Synthetic') on conflict(code) do update set display_name=excluded.display_name returning id");
 await db.query("insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",[f.building,p.rows[0].id]);
 await db.query("insert into units(id,building_id,code,unit_no,floor_label,status) values($1::uuid,$2,$1::text,'TEST','1','leased')",[f.unit,f.building]);
 await db.query("insert into customers(id,name) values($1,'Synthetic')",[f.customer]);
 await db.query("insert into lease_contracts(id,unit_id,customer_id,contract_no,start_date,expected_end_date,payment_cycle,payment_day,monthly_rent_xof,deposit_amount_xof,status,paid_through_date) values($1::uuid,$2,$3,$1::text,'2026-01-01','2027-12-31','monthly',1,950000,1900000,'active','2026-08-31')",[f.contract,f.unit,f.customer]);
 for(let k=0;k<3;k++)await db.query("insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,service_period_start,service_period_end,service_period_source,amount_xof,paid_amount_xof,status) values($1,$2,$3,$4,'lease_contract',$5,'lease_rent','Synthetic',$6,$6,$7,'Synthetic',950000,$8,$9)",[f.bills[k],f.building,f.unit,f.customer,f.contract,`2026-${String(9+k).padStart(2,'0')}-01`,k===1?'2026-10-31':k===0?'2026-09-30':'2026-11-30',[0,950000,850000][k],['overdue','paid','partial'][k]]);
 for(let k=0;k<2;k++){
  await db.query("insert into payments(id,unit_id,customer_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method) values($1,$2,$3,'lease_rent',$4,'2026-12-08',$5,'XOF',1,'cash')",[f.payments[k],f.unit,f.customer,f.contract,[950000,850000][k]]);
  await db.query('insert into payment_receivable_allocations(payment_id,receivable_id,amount_xof,actor_id,request_id) values($1,$2,$3,$4,$5)',[f.payments[k],f.bills[k+1],[950000,850000][k],f.actor,randomUUID()]);
 }
 await login(f.actor);return f;
}
async function review(f:Awaited<ReturnType<typeof seed>>,client=db){return (await client.query('select rental_correction_review_rpc($1) v',[f.unit])).rows[0].v;}
async function input(f:Awaited<ReturnType<typeof seed>>){return {kind:'lease_rent_receipt_reallocation',contractId:f.contract,expectedToken:(await review(f)).token,reason:'Synthetic correction of existing receipt to September and October; no new money.',inputSource:'natural_language',moves:f.payments.map((p,i)=>({paymentId:p,fromReceivableId:f.bills[i+1],toReceivableId:f.bills[i],amountXof:[950000,850000][i]}))};}
async function post(f:Awaited<ReturnType<typeof seed>>,v:unknown,id=randomUUID(),client=db){return (await client.query('select reallocate_lease_rent_receipts_rpc($1,$2,$3) v',[f.unit,v,id])).rows[0].v;}
it('moves receipts to the correct months while preserving all cash, contract and unit fields',async()=>{
 const f=await seed(),v=await input(f),before=await review(f),id=randomUUID();expect(await post(f,v,id)).toMatchObject({status:'completed',cashUnchanged:true});
 const after=await review(f);for(const key of ['payments','ledger','leases','unit','bookings','flags','cleaning'])expect(after.state[key]).toEqual(before.state[key]);
 const paid=f.bills.map(id=>after.state.receivables.find((r:{id:string})=>r.id===id).paid_amount_xof);expect(paid.map(Number)).toEqual([950000,850000,0]);
 expect(await post(f,v,id)).toMatchObject({requestId:id});await expect(post(f,{...v,reason:'Changed'},id)).rejects.toThrow('requestIdConflict');
 const result=await db.query('select rental_correction_status_rpc($1) v',[id]);expect(result.rows[0].v.status).toBe('completed');
 await db.query('reset role');const audits=await db.query("select actor_id,before_data,after_data from audit_logs where entity_id=$1 and action='reallocate_lease_rent_receipts'",[f.contract]);expect(audits.rowCount).toBe(1);expect(audits.rows[0].actor_id).toBe(f.actor);expect(audits.rows[0].before_data).toEqual(before);
});
it('rejects stale snapshots and a repeated fresh request without changing anything',async()=>{
 const f=await seed(),v=await input(f);await expect(post(f,{...v,expectedToken:'0'.repeat(32)})).rejects.toThrow('SnapshotChanged');await post(f,v);const after=await review(f);await expect(post(f,{...v,expectedToken:after.token})).rejects.toThrow('Unavailable');expect(await review(f)).toEqual(after);
});
it('rejects overpayment, duplicates, cross-contract targets and mismatched receipt amounts atomically',async()=>{
 for(const kind of ['over','duplicate','missing','amount','foreign']){
 const f=await seed(),v=await input(f),before=await review(f);
 if(kind==='over'){v.moves[0].toReceivableId=f.bills[0];v.moves[1].toReceivableId=f.bills[0];}
 if(kind==='duplicate')v.moves[1]={...v.moves[0]};
 if(kind==='missing')v.moves[1].toReceivableId=randomUUID();
 if(kind==='amount')v.moves[1].amountXof=840000;
 if(kind==='foreign'){const other=await seed();v.moves[0].toReceivableId=other.bills[0];await login(f.actor);}
 await expect(post(f,v)).rejects.toThrow();expect(await review(f)).toEqual(before);
 }
});
it('requires admin correction permission and has no anonymous/service execution',async()=>{
 const f=await seed(),v=await input(f);await db.query('reset role');await db.query("update user_profiles set role='finance' where id=$1",[f.actor]);await login(f.actor);await expect(post(f,v)).rejects.toThrow('Denied');await db.query('reset role');
 for(const role of ['anon','service_role']){await db.query('set role '+role);await expect(post(f,v)).rejects.toThrow('permission denied');await db.query('reset role');}
});
it('rolls back allocation edits if the audit write fails',async()=>{
 const f=await seed(),v=await input(f),before=await review(f);await db.query('reset role');
 await db.query("create function public.reject_reallocation_audit_test() returns trigger language plpgsql as $$ begin if new.action='reallocate_lease_rent_receipts' then raise exception 'syntheticAuditFailure'; end if; return new; end $$; create trigger reject_reallocation_audit_test before insert on audit_logs for each row execute function public.reject_reallocation_audit_test()");
 try{await login(f.actor);await expect(post(f,v)).rejects.toThrow('syntheticAuditFailure');expect(await review(f)).toEqual(before);}finally{await db.query('reset role');await db.query('drop trigger reject_reallocation_audit_test on audit_logs; drop function public.reject_reallocation_audit_test()');}
});

it.each([true,false])('serializes concurrent requests (same identity: %s)',async same=>{
 const f=await seed(),v=await input(f),id=randomUUID(),other=await cluster.connect();
 try{await login(f.actor,other);const outcomes=await Promise.allSettled([post(f,v,id),post(f,v,same?id:randomUUID(),other)]);expect(outcomes.filter(x=>x.status==='fulfilled')).toHaveLength(same?2:1);if(!same)expect(String((outcomes.find(x=>x.status==='rejected') as PromiseRejectedResult).reason)).toContain('SnapshotChanged');
 const a=await review(f);expect(f.bills.map(id=>Number(a.state.receivables.find((r:{id:string})=>r.id===id).paid_amount_xof))).toEqual([950000,850000,0]);
 }finally{await other.end();}
});
