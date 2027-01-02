// close_opportunity (#20 §7): status / reasons by label from live picklists, only fields the tenant has and can
// write, dry run by default, rerun safety, and the delivery project (reused when one is already linked).

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { classifyRisk } from '../src/utils/risk';
import { alreadyAt, pickDeliveryProject, pickOutcomeStage, pickOutcomeStatus } from '../src/utils/opportunity-close';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');
const config: McpServerConfig = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };
afterEach(() => jest.restoreAllMocks());

const STATUS = [{ value: '0', label: 'Not Ready To Buy' }, { value: '1', label: 'Active' }, { value: '2', label: 'Lost' }, { value: '3', label: 'Closed' }, { value: '4', label: 'Implemented' }];
const f = (name: string, extra: Record<string, any> = {}) => ({ name, dataType: 'string', isRequired: false, isReadOnly: false, isQueryable: true, isReference: false, isPickList: false, ...extra });
const FIELDS = [
  f('status', { isPickList: true, picklistValues: STATUS }),
  f('closedDate'), f('lostDate'), f('probability'),
  f('lossReason', { isPickList: true, picklistValues: [{ value: '1', label: 'Price' }, { value: '2', label: 'Competitor' }] }),
  f('lossReasonDetail'),
  // winReason exists but no winReasonDetail in this tenant
  f('winReason', { isPickList: true, picklistValues: [{ value: '7', label: 'Relationship' }] }),
];

const STAGES = f('stage', { isPickList: true, picklistValues: [{ value: '70', label: 'New Lead' }, { value: '73', label: 'Stage 4 Contract Sent' }, { value: '74', label: 'Stage 5 Closed' }] });

function world(opp: Record<string, any>, linkedProjects: Array<Record<string, any>> = [], fields: any[] = FIELDS) {
  let stored = { ...opp };
  const http = {
    get: jest.fn(async (e: string, id: number) => (e === 'Opportunities' && id === stored.id ? { ...stored } : e === 'Projects' ? linkedProjects.find((p) => p.id === id) ?? null : null)),
    update: jest.fn(async (e: string, id: number, patch: any, _o?: any) => { if (e === 'Projects') Object.assign(linkedProjects.find((p) => p.id === id)!, patch); else stored = { ...stored, ...patch }; }),
    query: jest.fn(async (e: string) => (e === 'Projects' ? linkedProjects : [])),
  };
  const svc = new AutotaskService(config, logger);
  jest.spyOn(svc as any, 'ensureClient').mockResolvedValue(http);
  jest.spyOn(svc, 'getFieldInfo').mockResolvedValue(fields as any);
  jest.spyOn(svc, 'getPicklistValues').mockImplementation(async (_e: string, field: string) =>
    (field === 'projectType' ? [{ value: '5', label: 'Client' }] : [{ value: '1', label: 'New' }]) as any);
  const createProject = jest.spyOn(svc, 'createProject').mockResolvedValue(777);
  return { svc, http, createProject };
}
const OPP = { id: 50, title: 'Firewall refresh', companyID: 0, ownerResourceID: 5, status: 1, probability: 60 };

describe('helpers', () => {
  test('status by stock label; override by label; renamed tenant returns the choices', () => {
    expect(pickOutcomeStatus(STATUS as any, 'won')).toEqual({ ok: true, value: 3, label: 'Closed' });
    expect(pickOutcomeStatus(STATUS as any, 'lost')).toEqual({ ok: true, value: 2, label: 'Lost' });
    expect(pickOutcomeStatus(STATUS as any, 'won', 'implemented')).toMatchObject({ value: 4 });
    expect(pickOutcomeStatus([{ value: '9', label: 'Signed' }] as any, 'won')).toMatchObject({ ok: false, choices: [{ value: 9, label: 'Signed' }] });
  });
  test('Implemented already counts as won', () => {
    expect(alreadyAt(STATUS as any, 4, 'won', 3)).toBe(true);
    expect(alreadyAt(STATUS as any, 4, 'lost', 2)).toBe(false);
    expect(alreadyAt(STATUS as any, 1, 'won', 3)).toBe(false);
  });
});

describe('closing stage', () => {
  const v = (...labels: string[]) => labels.map((label, i) => ({ value: String(i + 1), label })) as any;
  test('found by label, with or without a stage number; the specific one wins; none or two alike → left alone', () => {
    expect(pickOutcomeStage(v('New Lead', 'Stage 5 Closed'), 'won')).toMatchObject({ value: 2, label: 'Stage 5 Closed' });
    expect(pickOutcomeStage(v('5. Closed'), 'won')).toMatchObject({ value: 1 });
    expect(pickOutcomeStage(v('Closed', 'Closed Won', 'Closed Lost'), 'won')).toMatchObject({ value: 2 });
    expect(pickOutcomeStage(v('Closed', 'Closed Won', 'Closed Lost'), 'lost')).toMatchObject({ value: 3 });
    expect(pickOutcomeStage(v('New Lead', 'Stage 5 Closed'), 'lost')).toBeNull();
    expect(pickOutcomeStage(v('Stage 4 Closed', 'Stage 5 Closed'), 'won')).toBeNull();
    expect(pickOutcomeStage(v('Contract Sent', 'Not Closed Yet'), 'won')).toBeNull();
    expect(pickOutcomeStage(undefined, 'won')).toBeNull();
  });
  test('a win moves the deal to it; a loss and a deal already won keep their stage; read-only is not sent', async () => {
    const opp = { ...OPP, stage: 70 };
    const won = world(opp, [], [...FIELDS, STAGES]);
    const r = await won.svc.closeOpportunity({ opportunityID: 50, outcome: 'won', dryRun: false });
    expect(r).toMatchObject({ status: 'closed', notApplied: [], changes: { stage: { from: 70, to: 74 } }, changeLabels: { stage: { from: 'New Lead', to: 'Stage 5 Closed' }, status: { from: 'Active', to: 'Closed' } } });
    expect(won.http.update.mock.calls[0]![2]).toMatchObject({ stage: 74 });
    expect((await world(opp, [], [...FIELDS, STAGES]).svc.closeOpportunity({ opportunityID: 50, outcome: 'lost' })).changes).not.toHaveProperty('stage');
    expect(await world({ ...opp, status: 3 }, [], [...FIELDS, STAGES]).svc.closeOpportunity({ opportunityID: 50, outcome: 'won' })).toMatchObject({ status: 'unchanged' });
    expect((await world(opp, [], [...FIELDS, { ...STAGES, isReadOnly: true }]).svc.closeOpportunity({ opportunityID: 50, outcome: 'won' })).changes).not.toHaveProperty('stage');
  });
});

describe('what the person reads', () => {
  const say = async (svc: AutotaskService, name: string, args: Record<string, any>) => String(JSON.parse((await new AutotaskToolHandler(svc, logger).callTool(name, args)).content[0]!.text as string).message);
  test('names instead of ids, and every sentence ends', async () => {
    const linked = [{ id: 31, projectName: 'Cabling', projectType: 2, status: 1, projectLeadResourceID: 5 }];
    const { svc } = world({ ...OPP, stage: 70 }, linked, [...FIELDS, STAGES]);
    const args = { opportunityId: 50, outcome: 'won', createProject: true };
    const plan = await say(svc, 'autotask_close_opportunity', args);
    expect(plan).toContain('status: Active → Closed');
    expect(plan).toContain('stage: New Lead → Stage 5 Closed. Takes its proposal project');
    expect(await say(svc, 'autotask_close_opportunity', { ...args, dryRun: false, confirm: true })).toContain('Stage 5 Closed. Its proposal project "Cabling" is now live');
    linked[0]!.projectType = 2;
    expect(await say(svc, 'autotask_close_opportunity', { ...args, dryRun: false, confirm: true })).toContain('The deal was already closed that way. Its proposal project');
  });
  test('the sales cycle headline counts won deals still on a proposal', async () => {
    const { svc } = world(OPP);
    jest.spyOn(svc, 'reportSalesCycle').mockResolvedValue({ status: 'ok', summary: { opportunities: 1, won: 1, lost: 0, open: 0, won_proposal_not_live: 1 } });
    expect(await say(svc, 'autotask_report_sales_cycle', { opportunityId: 50 })).toContain('Findings: won_proposal_not_live 1.');
  });
});

describe('closeOpportunity', () => {
  test('registered as financial, dry-run first, in the financial category', () => {
    const d = TOOL_DEFINITIONS.find((x) => x.name === 'autotask_close_opportunity')!;
    expect(classifyRisk(d.name, d.annotations as any)).toBe('financial');
    expect((TOOL_CATEGORIES as any).financial.tools).toContain('autotask_close_opportunity');
  });
  test('lost: dry run by default writes nothing; plan has status, dates, probability, reason + detail', async () => {
    const { svc, http } = world(OPP);
    const r = await svc.closeOpportunity({ opportunityID: 50, outcome: 'lost', reason: 'competitor', reasonDetail: 'Went with incumbent', closedDate: '2026-11-17' });
    expect(r).toMatchObject({ status: 'planned', statusLabel: 'Lost', closedDate: '2026-11-17' });
    expect(r.changes).toEqual({
      status: { from: 1, to: 2 }, closedDate: { from: null, to: '2026-11-17T12:00:00Z' }, lostDate: { from: null, to: '2026-11-17T12:00:00Z' },
      probability: { from: 60, to: 0 }, lossReason: { from: null, to: 2 }, lossReasonDetail: { from: null, to: 'Went with incumbent' },
    });
    expect(http.update).not.toHaveBeenCalled();
  });
  test('won with dryRun:false writes the PATCH, reads back; a field the tenant lacks is reported, not sent', async () => {
    const { svc, http } = world(OPP);
    const r = await svc.closeOpportunity({ opportunityID: 50, outcome: 'won', reason: 'Relationship', reasonDetail: 'x', closedDate: '2026-11-17', dryRun: false });
    expect(http.update).toHaveBeenCalledWith('Opportunities', 50, { status: 3, closedDate: '2026-11-17T12:00:00Z', probability: 100, winReason: 7 });
    expect(r).toMatchObject({ status: 'closed', verified: true, notApplied: [], notSent: ['winReasonDetail'] });
    // rerun: already won → nothing written
    const again = await svc.closeOpportunity({ opportunityID: 50, outcome: 'won', closedDate: '2026-11-17', dryRun: false });
    expect(again).toMatchObject({ status: 'unchanged' });
    expect(http.update).toHaveBeenCalledTimes(1);
  });
  test('won + createProject creates the delivery project; an already-linked project is reused', async () => {
    const { svc, createProject } = world(OPP);
    const r = await svc.closeOpportunity({ opportunityID: 50, outcome: 'won', closedDate: '2026-11-17', createProject: true, dryRun: false });
    expect(createProject).toHaveBeenCalledWith({
      projectName: 'Firewall refresh', companyID: 0, projectType: 5, status: 1, startDateTime: '2026-11-17T00:00:00Z', endDateTime: '2026-12-17T00:00:00Z',
      opportunityID: 50, projectLeadResourceID: 5,
    });
    expect(r.project).toEqual({ status: 'created', projectID: 777, projectName: 'Firewall refresh' });

    const w2 = world({ ...OPP, status: 3 }, [{ id: 31, projectName: 'Existing' }]);
    const r2 = await w2.svc.closeOpportunity({ opportunityID: 50, outcome: 'won', createProject: true, dryRun: false });
    expect(r2).toMatchObject({ status: 'unchanged', project: { status: 'exists', projectID: 31 } });
    expect(w2.createProject).not.toHaveBeenCalled();
  });
  test('a proposal built before the win goes live: dry run first, then type Client, without a second project', async () => {
    const PROPOSAL = { id: 31, projectName: 'Cabling', projectType: 2, status: 0, startDateTime: '2026-11-01T00:00:00Z' };
    const { svc, http, createProject } = world(OPP, [{ id: 30, projectType: 8 }, { ...PROPOSAL }]);
    const o = { opportunityID: 50, outcome: 'won' as const, closedDate: '2026-11-17', createProject: true };
    const plan = await svc.closeOpportunity(o);
    expect(plan).toMatchObject({ status: 'planned', project: { status: 'go_live_planned', projectID: 31, body: { projectType: 5, status: 1, projectLeadResourceID: 5 } } });
    expect(plan.project.datesNote).toContain('2026-11-01');
    expect(http.update).not.toHaveBeenCalled();
    const r = await svc.closeOpportunity({ ...o, dryRun: false });
    expect(http.update).toHaveBeenCalledWith('Projects', 31, { projectType: 5, status: 1, projectLeadResourceID: 5 }, { patchOnly: true });
    expect(r).toMatchObject({ status: 'closed', project: { status: 'live', projectID: 31, verified: true } });
    expect(createProject).not.toHaveBeenCalled();
    // Again: the deal is won and the project is live, so nothing is written.
    expect(await svc.closeOpportunity({ ...o, dryRun: false })).toMatchObject({ status: 'unchanged', project: { status: 'exists', projectID: 31 } });
    expect(http.update).toHaveBeenCalledTimes(2);
  });
  test('a deal already won on the website: only the project is changed; a refusal is reported as partial', async () => {
    const w = world({ ...OPP, status: 3 }, [{ id: 31, projectName: 'Cabling', projectType: 2, status: 2, projectLeadResourceID: 9 }]);
    expect(await w.svc.closeOpportunity({ opportunityID: 50, outcome: 'won', dryRun: false })).toMatchObject({ status: 'unchanged', proposalNote: expect.stringContaining('createProject:true') });
    expect(w.http.update).not.toHaveBeenCalled();
    w.http.update.mockRejectedValueOnce(new Error('HTTP 500 no'));
    expect(await w.svc.closeOpportunity({ opportunityID: 50, outcome: 'won', createProject: true, dryRun: false })).toMatchObject({ status: 'partial', project: { status: 'failed', projectID: 31, error: 'HTTP 500 no' } });
    expect(await w.svc.closeOpportunity({ opportunityID: 50, outcome: 'won', createProject: true, dryRun: false })).toMatchObject({ status: 'closed', project: { status: 'live' } });
    expect(w.http.update.mock.calls.every((c) => c[0] === 'Projects' && JSON.stringify(c[2]) === '{"projectType":5}')).toBe(true);
  });
  test('which linked project: a live one wins, several proposals ask, a completed one is only taken live by name', () => {
    const p = (id: number, projectType: number, status = 1) => ({ id, projectName: `P${id}`, projectType, status });
    expect(pickDeliveryProject([])).toEqual({ kind: 'none' });
    expect(pickDeliveryProject([p(1, 3), p(2, 8)])).toEqual({ kind: 'none' });
    expect(pickDeliveryProject([p(1, 2), p(2, 5)])).toMatchObject({ kind: 'exists', project: { id: 2 } });
    expect(pickDeliveryProject([p(1, 2), p(2, 2)])).toMatchObject({ kind: 'invalid', error: expect.stringContaining('1 "P1", 2 "P2"') });
    expect(pickDeliveryProject([p(1, 2), p(2, 2)], 2)).toMatchObject({ kind: 'go_live', project: { id: 2 } });
    expect(pickDeliveryProject([p(1, 2, 5)])).toMatchObject({ kind: 'exists' });
    expect(pickDeliveryProject([p(1, 2, 5)], 1)).toMatchObject({ kind: 'go_live' });
    expect(pickDeliveryProject([p(1, 2)], 7)).toMatchObject({ kind: 'invalid' });
  });
  test('dates given for a proposal are refused, not ignored', async () => {
    const { svc, http } = world(OPP, [{ id: 31, projectName: 'Cabling', projectType: 2, status: 1 }]);
    expect(await svc.closeOpportunity({ opportunityID: 50, outcome: 'won', createProject: true, projectStartDate: '2026-12-01', dryRun: false })).toMatchObject({ status: 'invalid', error: expect.stringContaining('planned with') });
    expect(http.update).not.toHaveBeenCalled();
  });
  test('project failure after the close is reported as partial', async () => {
    const { svc, createProject } = world(OPP);
    createProject.mockRejectedValue(new Error('HTTP 500 boom'));
    const r = await svc.closeOpportunity({ opportunityID: 50, outcome: 'won', closedDate: '2026-11-17', createProject: true, dryRun: false });
    expect(r).toMatchObject({ status: 'partial', project: { status: 'failed', error: 'HTTP 500 boom' } });
  });
  test('refusals: bad outcome, createProject on lost, unknown reason, bad date, missing opportunity', async () => {
    const { svc, http } = world(OPP);
    expect(await svc.closeOpportunity({ opportunityID: 50, outcome: 'maybe' as any })).toMatchObject({ status: 'invalid' });
    expect(await svc.closeOpportunity({ opportunityID: 50, outcome: 'lost', createProject: true })).toMatchObject({ status: 'invalid' });
    expect(await svc.closeOpportunity({ opportunityID: 50, outcome: 'lost', reason: 'Weather' })).toMatchObject({ status: 'invalid', choices: [{ value: 1, label: 'Price' }, { value: 2, label: 'Competitor' }] });
    expect(await svc.closeOpportunity({ opportunityID: 50, outcome: 'lost', closedDate: '17/11/2026' })).toMatchObject({ status: 'invalid' });
    expect(await svc.closeOpportunity({ opportunityID: 51, outcome: 'lost' })).toMatchObject({ status: 'not_found' });
    expect(http.update).not.toHaveBeenCalled();
  });
});
