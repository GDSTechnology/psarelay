// Creating a product: Autotask requires a billing code, which the tool used to neither offer nor ask for.
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';

const logger = new Logger('error');
const many = (n: number, productCategory: number, productBillingCodeID: number) => Array.from({ length: n }, () => ({ productCategory, productBillingCodeID, isActive: true }));

function setup(products: any[], codes: any[] = [{ id: 900, name: 'Hardware', isActive: true }, { id: 901, name: 'Software', isActive: true }]) {
  const service = new AutotaskService({ autotask: { username: 'u', secret: 's', integrationCode: 'c' } } as any, logger);
  const http = {
    query: jest.fn(async (entity: string, filters: any[], opts?: any) => {
      if (entity === 'BillingCodes') return codes.filter((c) => filters[0].value.includes(c.id));
      const cat = filters.find((f) => f.field === 'productCategory');
      return products.filter((p) => !cat || p.productCategory === cat.value).slice(0, opts?.maxRecords);
    }),
    create: jest.fn(async (_entity: string, _data: any) => 77),
  };
  jest.spyOn(service as any, 'ensureClient').mockResolvedValue(http);
  const handler = new AutotaskToolHandler(service, logger);
  const run = async (args: any) => { const r = await handler.callTool('autotask_create_product', args); return { isError: r.isError, text: r.content[0].text as string }; };
  return { http, run };
}

describe('autotask_create_product', () => {
  test('fills in the billing code its category uses, and says so', async () => {
    const { http, run } = setup([...many(9, 8, 900), ...many(1, 8, 901), ...many(50, 9, 901)]);
    const r = await run({ name: 'Laptop', productCategory: 8, isSerialized: true });
    expect(http.create).toHaveBeenCalledWith('Products', { name: 'Laptop', productCategory: 8, isSerialized: true, isActive: true, productBillingCodeID: 900 });
    expect(r.text).toContain('Hardware');
    expect(r.text).toContain('used by 9 of 10 products in this category');
  });
  test('a code that was given is used as is, without looking any up', async () => {
    const { http, run } = setup(many(9, 8, 900));
    await run({ name: 'Laptop', productCategory: 8, productBillingCodeID: 901, isActive: false });
    expect(http.create).toHaveBeenCalledWith('Products', expect.objectContaining({ productBillingCodeID: 901, isActive: false, isSerialized: false }));
    expect(http.query).not.toHaveBeenCalled();
  });
  test('a mixed category creates nothing and lists the choices', async () => {
    const { http, run } = setup([...many(5, 8, 900), ...many(5, 8, 901), ...many(90, 9, 900)]);
    const r = await run({ name: 'Bundle', productCategory: 8 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Nothing was created.*900.*Hardware.*901.*Software/s);
    expect(http.create).not.toHaveBeenCalled();
  });
  test('a new category, or none, goes by the whole catalog', async () => {
    const { http, run } = setup(many(20, 9, 900));
    await run({ name: 'A', productCategory: 8 });
    await run({ name: 'B' });
    expect(http.create.mock.calls.map((c) => c[1].productBillingCodeID)).toEqual([900, 900]);
  });
  test('the catalog is read whole: its oldest products may be coded differently', async () => {
    const { http, run } = setup([...many(2000, 9, 901), ...many(12_000, 9, 900)]);
    await run({ name: 'A' });
    expect(http.create.mock.calls[0][1].productBillingCodeID).toBe(900);
  });
  test('an inactive code is never filled in', async () => {
    const { http, run } = setup([...many(9, 8, 900), ...many(4, 8, 901)], [{ id: 900, name: 'Old', isActive: false }, { id: 901, name: 'Software', isActive: true }]);
    await run({ name: 'A', productCategory: 8 });
    expect(http.create.mock.calls[0][1].productBillingCodeID).toBe(901);
  });
  test('an empty catalog asks for the code', async () => {
    const { http, run } = setup([]);
    expect((await run({ name: 'A' })).text).toContain('Pass productBillingCodeID');
    expect(http.create).not.toHaveBeenCalled();
  });
  test('create and update offer the field', () => {
    for (const n of ['autotask_create_product', 'autotask_update_product']) expect(TOOL_DEFINITIONS.find((t) => t.name === n)!.inputSchema.properties).toHaveProperty('productBillingCodeID');
  });
});
