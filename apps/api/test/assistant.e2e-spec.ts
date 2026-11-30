import Anthropic from '@anthropic-ai/sdk';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addDays, type AssistantStreamEvent, localToUtc, todayIn } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AssistantService, MONA_MODEL } from '../src/assistant/assistant.service.js';
import { AssistantTools } from '../src/assistant/assistant.tools.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { TenantContext } from '../src/tenancy/tenant.types.js';
import { approveBusiness } from './business.js';

type StreamParams = Anthropic.Beta.MessageCreateParamsStreaming & { messages: Anthropic.Beta.BetaMessageParam[] };
type Step = (params: StreamParams) => Anthropic.Beta.BetaMessage | Error;

/**
 * A stand-in for the Anthropic client: plays back scripted replies and keeps
 * a copy of every request. The tests never reach the real API, which would
 * cost money and answer differently every run.
 */
function fakeClient(script: Step[]) {
  const requests: StreamParams[] = [];
  const client = {
    beta: {
      messages: {
        stream(params: StreamParams) {
          requests.push(structuredClone(params));
          const step = script.shift();
          const onText: ((delta: string) => void)[] = [];
          return {
            on(event: string, fn: (delta: string) => void) {
              if (event === 'text') onText.push(fn);
              return this;
            },
            currentMessage: undefined,
            async finalMessage() {
              if (!step) throw new Error('script exhausted');
              const out = step(params);
              if (out instanceof Error) throw out;
              for (const block of out.content) if (block.type === 'text') onText.forEach((fn) => fn(block.text));
              return out;
            },
          };
        },
      },
    },
  };
  return { client, requests };
}

function reply(content: unknown[], stop_reason: Anthropic.Beta.BetaStopReason, usage?: object): Anthropic.Beta.BetaMessage {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: MONA_MODEL,
    content,
    stop_reason,
    stop_sequence: null,
    stop_details: null,
    usage: usage ?? { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Beta.BetaMessage;
}
const text = (t: string) => ({ type: 'text', text: t, citations: null });
const toolUse = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });

describe('Mona, the assistant (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let tools: AssistantTools;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const NY = 'America/New_York';
  const owner = { email: `mona-own-${stamp}@test.local`, password: pw, name: 'Olive Owner' };
  const designer = { email: `mona-dsg-${stamp}@test.local`, password: pw, name: 'Dee Designer' };
  const stranger = { email: `mona-str-${stamp}@test.local`, password: pw, name: 'Sam Stranger' };
  const client = { name: 'Casey Client', email: `mona-client-${stamp}@test.local`, phone: '+1 212 555 0199' };

  let ownerToken = '';
  let dsgToken = '';
  let strangerToken = '';
  let salonId = '';
  let ownerMemberId = '';
  let dsgMemberId = '';
  let cutId = '';
  let customerId = '';
  let D = '';
  let managerTenant: TenantContext;
  let designerTenant: TenantContext;

  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const useClient = (fake: unknown) => {
    (app.get(AssistantService) as unknown as { client: unknown }).client = fake;
  };

  /** Posts one message and returns the stream's events in order. */
  async function chat(token: string, body: object): Promise<AssistantStreamEvent[]> {
    const res = await api()
      .post(`/salons/${salonId}/assistant/chat`)
      .set(auth(token))
      .send(body)
      .buffer(true)
      .parse((r, cb) => {
        let data = '';
        r.on('data', (c: Buffer) => (data += c.toString()));
        r.on('end', () => cb(null, data));
      })
      .expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    return (res.body as string)
      .split('\n\n')
      .filter((b) => b.startsWith('data:'))
      .map((b) => JSON.parse(b.slice(5)) as AssistantStreamEvent);
  }
  const conversationOf = (events: AssistantStreamEvent[]) =>
    (events.find((e) => e.type === 'conversation') as { conversationId: string } | undefined)?.conversationId;
  const storedMessages = async (id: string) =>
    ((await prisma.assistantConversation.findUniqueOrThrow({ where: { id } })).messages as unknown[]).length;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    tools = app.get(AssistantTools);

    ownerToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    dsgToken = (await api().post('/auth/register').send(designer).expect(201)).body.accessToken;
    strangerToken = (await api().post('/auth/register').send(stranger).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    salonId = (await api().post('/salons').set(auth(ownerToken)).send({ name: 'Mona Studio', slug: `mona-${stamp}`, timezone: NY }).expect(201)).body.id;
    ownerMemberId = (await api().get(`/salons/${salonId}/members`).set(auth(ownerToken)).expect(200)).body[0].id;

    const inv = await api().post(`/salons/${salonId}/invitations`).set(auth(ownerToken)).send({ email: designer.email, roles: ['DESIGNER'] }).expect(201);
    await api().post(`/invitations/${inv.body.inviteUrl.split('/invite/')[1]}/accept`).set(auth(dsgToken)).expect(200);
    const members = (await api().get(`/salons/${salonId}/members`).set(auth(ownerToken)).expect(200)).body;
    dsgMemberId = members.find((m: { displayName: string }) => m.displayName === designer.name).id;

    const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 540, endMinutes: 1020 }));
    await api().put(`/salons/${salonId}/hours/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    await api().put(`/salons/${salonId}/members/${ownerMemberId}/availability/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    cutId = (
      await api().post(`/salons/${salonId}/services`).set(auth(ownerToken)).send({ designerId: ownerMemberId, name: 'Cut', priceCents: 6500, durationMin: 60 }).expect(201)
    ).body.id;

    D = addDays(todayIn(NY), 7);
    const booked = await api()
      .post(`/salons/${salonId}/appointments`)
      .set(auth(ownerToken))
      .send({ designerId: ownerMemberId, serviceId: cutId, startAt: localToUtc(D, 600, NY).toISOString(), customer: client })
      .expect(201);
    customerId = booked.body.customer.id;

    managerTenant = { salonId, membership: { id: ownerMemberId, roles: ['MANAGER', 'DESIGNER'], displayName: owner.name } };
    designerTenant = { salonId, membership: { id: dsgMemberId, roles: ['DESIGNER'], displayName: designer.name } };
  });

  afterEach(() => useClient(null));

  afterAll(async () => {
    await app.close();
  });

  describe('switched off (no API key)', () => {
    it('reports herself unavailable, and a chat ends at once without saving anything', async () => {
      const status = await api().get(`/salons/${salonId}/assistant/status`).set(auth(dsgToken)).expect(200);
      expect(status.body).toEqual({ available: false, reason: 'OFF' });

      const before = await prisma.assistantConversation.count({ where: { salonId } });
      expect(await chat(ownerToken, { message: 'Who is in tomorrow?' })).toEqual([{ type: 'error', code: 'UNAVAILABLE', reason: 'OFF' }]);
      expect(await prisma.assistantConversation.count({ where: { salonId } })).toBe(before);
    });

    it('is closed to anyone outside the business and checks the message', async () => {
      await api().get(`/salons/${salonId}/assistant/status`).set(auth(strangerToken)).expect(403);
      await api().post(`/salons/${salonId}/assistant/chat`).set(auth(strangerToken)).send({ message: 'hi' }).expect(403);
      await api().post(`/salons/${salonId}/assistant/chat`).set(auth(ownerToken)).send({ message: '   ' }).expect(400);
    });
  });

  describe('the conversation loop', () => {
    let conversationId = '';

    it('runs a tool round, streams the reply, and saves the turn', async () => {
      const { client: fake, requests } = fakeClient([
        () => reply([toolUse('tu_1', 'get_schedule', { from: D, to: D })], 'tool_use'),
        () => reply([text('You have one appointment.')], 'end_turn'),
      ]);
      useClient(fake);

      const events = await chat(ownerToken, { message: `What is on ${D}?`, locale: 'es' });
      expect(events.map((e) => e.type)).toEqual(['tool', 'text', 'conversation', 'done']);
      expect(events[0]).toEqual({ type: 'tool', name: 'get_schedule' });
      expect(events[1]).toEqual({ type: 'text', text: 'You have one appointment.' });
      conversationId = conversationOf(events)!;

      // The request shape decided for Mona: the current Opus, fixed tools and prompt, fallbacks on.
      const [first, second] = requests;
      expect(first).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', cache_control: { type: 'ephemeral' } });
      expect(first.tools?.map((t) => (t as { name: string }).name)).toContain('find_open_times');
      // The per-turn facts lead the person's own message, so they last through every tool round.
      const asked = first.messages[0] as { role: string; content: { text: string }[] };
      expect(asked.role).toBe('user');
      expect(asked.content[0].text).toMatch(/^<context>/);
      expect(asked.content[0].text).toContain('Mona Studio');
      expect(asked.content[0].text).toContain('App language: Spanish');
      expect(asked.content[1].text).toBe(`What is on ${D}?`);
      expect(second.messages).toHaveLength(3);

      // The tool result went back with the appointment in local time, contact fields included for a manager.
      const results = second.messages[2] as { role: string; content: { tool_use_id: string; content: string; is_error: boolean }[] };
      expect(results.role).toBe('user');
      expect(results.content[0]).toMatchObject({ tool_use_id: 'tu_1', is_error: false });
      const schedule = JSON.parse(results.content[0].content);
      expect(schedule.appointments[0]).toMatchObject({ date: D, start: '10:00', end: '11:00', service: 'Cut', priceUsd: 65 });
      expect(schedule.appointments[0].client).toMatchObject({ name: client.name, email: client.email });

      // user, assistant(tool_use), user(tool_result), assistant(text)
      expect(await storedMessages(conversationId)).toBe(4);
      const usage = await prisma.assistantUsage.findFirstOrThrow({ where: { salonId } });
      expect(usage).toMatchObject({ inputTokens: 2000, outputTokens: 200, cacheReadTokens: 1000 });
      // 2000×4 + 200×20 + 1000×0.2 micro-dollars
      expect(usage.costMicros).toBe(12_200n);
    });

    it('replays the stored history unchanged on the next turn', async () => {
      const { client: fake, requests } = fakeClient([() => reply([text('Still one.')], 'end_turn')]);
      useClient(fake);
      const stored = (await prisma.assistantConversation.findUniqueOrThrow({ where: { id: conversationId } })).messages;

      const events = await chat(ownerToken, { conversationId, message: 'And now?' });
      expect(events.map((e) => e.type)).toEqual(['text', 'conversation', 'done']);
      expect(requests[0].messages.slice(0, 4)).toEqual(stored);
      expect((requests[0].messages[4] as { content: { text: string }[] }).content[1]).toEqual({ type: 'text', text: 'And now?' });
      expect(await storedMessages(conversationId)).toBe(6);
    });

    it('leaves the history untouched when a turn fails or is declined', async () => {
      useClient(fakeClient([() => new Error('boom'), () => new Error('boom'), () => new Error('boom')]).client);
      expect((await chat(ownerToken, { conversationId, message: 'Again?' })).at(-1)).toEqual({ type: 'error', code: 'FAILED' });

      useClient(fakeClient([() => reply([], 'refusal')]).client);
      expect(await chat(ownerToken, { conversationId, message: 'Something else' })).toEqual([{ type: 'error', code: 'DECLINED' }]);

      expect(await storedMessages(conversationId)).toBe(6);
    });

    it('drops what a declined model started before a fallback took over, and prices each model', async () => {
      const before = (await prisma.assistantUsage.findFirstOrThrow({ where: { salonId } })).costMicros;
      const { client: fake, requests } = fakeClient([
        () =>
          reply(
            [
              { type: 'thinking', thinking: '', signature: 'sig' },
              toolUse('tu_old', 'list_team', {}),
              { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-4-8' } },
              text('From the fallback.'),
            ],
            'end_turn',
            {
              input_tokens: 200,
              output_tokens: 60,
              iterations: [
                { type: 'message', model: 'claude-opus-5-5', input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
                { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
              ],
            },
          ),
      ]);
      useClient(fake);

      const events = await chat(ownerToken, { message: 'Who works here?' });
      expect(events.map((e) => e.type)).toEqual(['text', 'conversation', 'done']); // no tool ran
      expect(requests).toHaveLength(1);
      const row = await prisma.assistantConversation.findUniqueOrThrow({ where: { id: conversationOf(events)! } });
      const kept = (row.messages as { role: string; content: { type: string }[] }[])[1].content.map((b) => b.type);
      expect(kept).toEqual(['fallback', 'text']);
      // Opus 5.5 hop 100×4 + 10×20, Opus 4.8 hop 100×5 + 50×25
      const after = (await prisma.assistantUsage.findFirstOrThrow({ where: { salonId } })).costMicros;
      expect(after - before).toBe(2_350n);
    });

    it('starts over instead of continuing a conversation once contact details are no longer visible', async () => {
      const { client: fake, requests } = fakeClient([() => reply([text('Hello again.')], 'end_turn')]);
      useClient(fake);
      await prisma.salonMembership.update({ where: { id: ownerMemberId }, data: { roles: ['DESIGNER'] } });
      try {
        const events = await chat(ownerToken, { conversationId, message: 'What was that number?' });
        expect(requests[0].messages).toHaveLength(1); // none of the old history, tool results included
        expect(conversationOf(events)).not.toBe(conversationId);
        expect(await storedMessages(conversationId)).toBe(6);
      } finally {
        await prisma.salonMembership.update({ where: { id: ownerMemberId }, data: { roles: ['MANAGER', 'DESIGNER'] } });
      }
    });

    it('keeps each person’s conversations their own', async () => {
      useClient(fakeClient([]).client);
      await api().post(`/salons/${salonId}/assistant/chat`).set(auth(dsgToken)).send({ conversationId, message: 'Hi' }).expect(404);
    });

    it('stops for the month once the business reaches its cap', async () => {
      useClient(fakeClient([]).client);
      await prisma.assistantUsage.updateMany({ where: { salonId }, data: { costMicros: 20_000_000n } });

      const status = await api().get(`/salons/${salonId}/assistant/status`).set(auth(ownerToken)).expect(200);
      expect(status.body).toEqual({ available: false, reason: 'CAP_REACHED' });
      expect(await chat(ownerToken, { message: 'Hi' })).toEqual([{ type: 'error', code: 'UNAVAILABLE', reason: 'CAP_REACHED' }]);
    });
  });

  describe('tools', () => {
    it('hide client contact details from someone who is not a manager', async () => {
      const asDesigner = JSON.parse((await tools.run(designerTenant, 'get_schedule', { from: D, to: D })).content);
      expect(asDesigner.appointments[0].client.name).toBe(client.name);
      expect(asDesigner.appointments[0].client.email).toBeUndefined();
      expect(asDesigner.appointments[0].client.phone).toBeUndefined();

      const found = JSON.parse((await tools.run(designerTenant, 'find_clients', { query: 'Casey' })).content);
      expect(found[0]).toMatchObject({ id: customerId, name: client.name });
      expect(found[0].email).toBeUndefined();

      const record = JSON.parse((await tools.run(designerTenant, 'get_client', { client_id: customerId })).content);
      expect(record.email).toBeUndefined();
      expect(record.recentAppointments[0]).toMatchObject({ when: `${D} 10:00`, service: 'Cut' });

      const asManager = JSON.parse((await tools.run(managerTenant, 'find_clients', { query: 'Casey' })).content);
      expect(asManager[0]).toMatchObject({ email: client.email, phone: client.phone });

      // Searching by a field you cannot read would spell it out one keystroke at a time.
      expect(JSON.parse((await tools.run(designerTenant, 'find_clients', { query: client.email })).content)).toEqual([]);
      expect(JSON.parse((await tools.run(designerTenant, 'find_clients', { query: '555 0199' })).content)).toEqual([]);
      expect(JSON.parse((await tools.run(managerTenant, 'find_clients', { query: client.email })).content)).toHaveLength(1);
    });

    it('read the business, the team, services, hours and open times', async () => {
      const business = JSON.parse((await tools.run(designerTenant, 'get_business', {})).content);
      expect(business).toMatchObject({ name: 'Mona Studio', timezone: NY });
      expect(business.openingHours[1]).toEqual({ day: 'Monday', hours: '09:00–17:00' });

      const team = JSON.parse((await tools.run(designerTenant, 'list_team', {})).content);
      expect(team.find((m: { id: string }) => m.id === dsgMemberId).roles).toEqual(['takes appointments']);

      const services = JSON.parse((await tools.run(designerTenant, 'list_services', { team_member_id: ownerMemberId })).content);
      expect(services[0]).toMatchObject({ id: cutId, name: 'Cut', priceUsd: 65, durationMin: 60, teamMember: owner.name });

      const hours = JSON.parse((await tools.run(designerTenant, 'get_team_member_hours', { team_member_id: ownerMemberId })).content);
      expect(hours.weeklyHours[0]).toEqual({ day: 'Sunday', hours: '09:00–17:00' });

      const open = JSON.parse(
        (await tools.run(designerTenant, 'find_open_times', { team_member_id: ownerMemberId, service_id: cutId, from: D, days: 1 })).content,
      );
      expect(open.days[0].date).toBe(D);
      expect(open.days[0].times).toContain('09:00');
      expect(open.days[0].times).not.toContain('10:00'); // Casey's appointment
    });

    it('answer bad input and unknown records with an error result, never a thrown error', async () => {
      const cases: [string, unknown][] = [
        ['get_schedule', { from: 'tomorrow', to: D }],
        ['get_schedule', { from: D, to: addDays(D, 40) }],
        ['get_client', { client_id: '00000000-0000-4000-8000-000000000000' }],
        ['delete_everything', {}],
      ];
      for (const [name, input] of cases) {
        const out = await tools.run(designerTenant, name, input);
        expect(out.isError).toBe(true);
        expect(out.content.length).toBeGreaterThan(0);
      }
    });
  });
});
