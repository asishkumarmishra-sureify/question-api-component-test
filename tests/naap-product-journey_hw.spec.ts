// NAAP product journey - API tests (Agent starts from the agent panel, Insured signs).
//
// TC01  Begin Quote opens the quote page with the agent details
// TC02  Get Your Quote gives a premium and moves on to the application
// TC03  Agent fills all the application pages and passes the application to the Insured
// TC04  Insured clears the identity check, accepts the terms and signs the documents
// TC05  Cell phone without formatting is not accepted
// TC06  Occupation is mandatory when the insured is employed
// TC07  Primary beneficiary needs a last name
// TC08  Owner name and address are mandatory even when the insured is the owner
//
// Data: test-data/naap-product-journey_hw.json (sureify_ids and option labels only).

import { test, expect } from '../fixtures/acquire';
import type { AnswerValue, ApplicationSession } from '../src/engine/ApplicationSession';
import data from '../test-data/naap-product-journey_hw.json';

type Answers = Record<string, AnswerValue>;
type Acquire = { startFromAgentPanel(agent: Record<string, unknown>): Promise<ApplicationSession> };

// Application pages in the order the Agent sees them.
const INSURED_PAGE = 'Proposed Insured Information';
const OWNER_PAGE = 'Proposed Owner Information';
const BENEFICIARY_PAGE = 'Beneficiary Information';

const APPLICATION_PAGES = [
  INSURED_PAGE,
  OWNER_PAGE,
  BENEFICIARY_PAGE,
  'Existing Insurance',
  'Proposed Insured Health Information',
  'HIV Testing Consent',
  'Temporary Insurance Agreement',
  'Secondary Addressee Information',
  'Premium Payment',
  'Agent Supplemental Information',
];

function pageData(title: string): Answers {
  const answers = (data.pages as Record<string, Answers>)[title];
  if (!answers) throw new Error(`No test data for page "${title}" in naap-product-journey_hw.json`);
  return answers;
}

// Agent panel > Initiate > Begin Quote
async function beginQuote(acquire: Acquire) {
  return acquire.startFromAgentPanel(data.agent);
}

// Quote page done, we are on the first application page
async function goToApplication(acquire: Acquire) {
  const app = await beginQuote(acquire);
  await app.answerPage(data.quote);
  await app.callButtonApi('CalculateButton');
  await app.continue();
  return app;
}

// Fill one page with the data from the json and press Continue
async function fillPageAndContinue(app: ApplicationSession, title: string) {
  await app.answerPage(pageData(title));
  return app.continue();
}

test.describe('NAAP product journey', () => {

  test('TC01 - Begin Quote opens the quote page with the agent details', async ({ acquire }) => {
    const app = await beginQuote(acquire);

    expect(app.status).toBe('quote');
    expect(app.tree.activeBreadcrumbTitle()).toBe('Case Setup');

    // agent details sent from the agent panel are saved on the application
    expect(app.adm['Agent.FullName']).toBe(data.agent.agentName);
    expect(app.adm['Agent.AgentNumber']).toBe(data.agent.agentNumber);

    // main quote fields and the Get Your Quote button are there
    expect(app.tree.bySureifyId('Insured.FirstName'), 'Insured.FirstName').toBeTruthy();
    expect(app.tree.bySureifyId('Insured.DateOfBirth'), 'Insured.DateOfBirth').toBeTruthy();
    expect(app.tree.bySureifyId('Quote.TermPeriod'), 'Quote.TermPeriod').toBeTruthy();
    expect(app.tree.bySureifyId('Quote.FaceAmount'), 'Quote.FaceAmount').toBeTruthy();
    expect(app.tree.bySureifyId('CalculateButton'), 'Get Your Quote button').toBeTruthy();
  });

  test('TC02 - Get Your Quote gives a premium and moves on to the application', async ({ acquire }) => {
    const app = await beginQuote(acquire);
    await app.answerPage(data.quote);

    const quote = await app.callButtonApi('CalculateButton');
    expect(quote.response?.success, 'quote API success flag').toBe(true);
    expect(Number(quote.response?.quote?.modalPremium), 'modal premium').toBeGreaterThan(0);

    const page = await app.continue();
    expect(app.status).toBe('questions');
    await page.expectNoErrors();
    await page.expectEchoConsistent();
    await page.expectBreadcrumbTitle(INSURED_PAGE);

    // premium is carried into the application and a policy number is generated
    expect(Number(app.adm['Quote.Response.ModalPremium']), 'premium saved on the application').toBeGreaterThan(0);
    expect(app.adm['PolicyInfoPolicyNumber'], 'policy number').toBeTruthy();

    // left menu shows the application pages.
    // Temporary Insurance Agreement is not checked here, it shows up only after the insured page is submitted.
    const menu = app.tree.allBreadcrumbs().filter(b => b.show !== false).map(b => b.title);
    for (const title of APPLICATION_PAGES) {
      if (title === 'Temporary Insurance Agreement') continue;
      expect(menu, `"${title}" in the left menu`).toContain(title);
    }
  });

  test('TC03 - Agent fills all the application pages and passes the application to the Insured', async ({ acquire }) => {
    const app = await goToApplication(acquire);

    const lastPage = await test.step('Fill all the application pages', async () => {
      let page;
      for (let i = 0; i < APPLICATION_PAGES.length; i++) {
        const title = APPLICATION_PAGES[i];
        expect(app.tree.activeBreadcrumbTitle(), `page ${i + 1}`).toBe(title);

        page = await fillPageAndContinue(app, title);
        await page.expectNoErrors();
        await page.expectEchoConsistent();

        // after the last page we stay on it and get the hand-off, so no next page to check
        const nextTitle = APPLICATION_PAGES[i + 1];
        if (nextTitle) await page.expectBreadcrumbTitle(nextTitle);
      }
      return page!;
    });

    await test.step('All pages are completed and the hand-off to the Insured is offered', async () => {
      const menu = app.tree.allBreadcrumbs().filter(b => b.show !== false);
      const pending = menu.slice(0, -1).filter(b => b.state !== 'completed').map(b => b.title);
      expect(pending, 'pages not completed').toEqual([]);

      expect(app.handoff, 'hand-off offer').toBeTruthy();
      expect(app.handoff!.transition_roles?.map(r => r.name)).toContain('Insured');
      expect(app.handoff!.notification_page?.title).toBe('Pass application to Insured');
    });

    await test.step('Answers are saved', async () => {
      expect(app.listRows('BenePrimary.DesignationsGroup'), 'primary beneficiaries').toHaveLength(1);
      expect(app.listRows('BeneContingent.DesignationsGroup'), 'contingent beneficiaries').toHaveLength(1);
      await lastPage.expectAdmPersisted();
    });

    await test.step('Pass the application to the Insured', async () => {
      await app.passTo('Insured');
      expect(app.status).toBe('role_switching');
      expect(app.tree.bySureifyId('Transition')?.raw.question_text).toContain('It can be accessed only by <b> Insured</b>');
    });
  });

  test('TC04 - Insured clears the identity check, accepts the terms and signs the documents', async ({ acquire }) => {
    test.setTimeout(300_000); // document generation on the signing service can take a few minutes

    // Pre-condition: Agent has completed the application and passed it to the Insured
    const agent = await goToApplication(acquire);
    for (const title of APPLICATION_PAGES) {
      await fillPageAndContinue(agent, title);
    }
    await agent.passTo('Insured');

    const insured = await agent.openNextRoleSession();
    expect(insured.status, 'Insured link opens the identity check').toBe('challenge');

    await test.step('Wrong zip code is rejected', async () => {
      await insured.verifyIdentity(data.insured.wrongIdentityCheck);
      expect(insured.status).toBe('challenge');
      expect(insured.identityError).toMatch(/does not match our records/i);
    });

    await test.step('Correct date of birth and zip code open the Terms of Use', async () => {
      const termsPage = await insured.verifyIdentity(data.insured.identityCheck);
      expect(insured.identityError).toBe('');
      expect(insured.role).toBe('Insured');
      expect(insured.uid, 'Insured works in a separate session').not.toBe(agent.uid);
      await termsPage.expectQuestions({ visible: ['TermsAndConditionsConsent2'] });

      // what the Agent entered is available to the Insured
      expect(insured.adm['Insured.SSN']).toBe(pageData(INSURED_PAGE)['Insured.SSN']);
    });

    await test.step('Accept the Terms of Use', async () => {
      await insured.answerPage(data.insured.termsOfUse);
      const signaturePage = await insured.continue();
      expect(insured.status).toBe('signature');
      await signaturePage.expectNoErrors();
      await signaturePage.expectQuestions({ visible: ['InsuredSignatureSigningCity', 'InsuredSignatureSigningState'] });
    });

    await test.step('Give the signing city and state', async () => {
      await insured.answerPage(data.insured.signaturePage);
      await insured.continue();
      expect(insured.status).toBe('e-signature');
      expect(insured.esign?.signatory_group).toBe('Insured');
      expect(insured.esign?.applicable_forms?.length, 'forms to sign').toBeGreaterThan(0);
    });

    await test.step('Sign the documents', async () => {
      const { unsignedDocuments, signedDocuments } = await insured.sign();
      expect(unsignedDocuments.length, 'documents generated').toBeGreaterThan(0);
      expect(signedDocuments.length, 'documents signed').toBe(unsignedDocuments.length);

      // every signed document should be a real PDF (file starts with %PDF)
      for (const doc of signedDocuments) {
        const fileStart = Buffer.from(doc.data.slice(0, 8), 'base64').toString('latin1');
        expect(fileStart, `document ${doc.document_id}`).toMatch(/^%PDF/);
      }
      expect(insured.signatureInfo?.envelopeSigned, 'envelope signed').toBe(true);
    });

    await test.step('Pass the application back to the Agent', async () => {
      expect(insured.handoff?.transition_roles?.map(r => r.name)).toContain('Agent');
      await insured.passTo('Agent');
      expect(insured.status).toBe('role_switching');
      expect(insured.tree.bySureifyId('Transition')?.raw.question_text).toContain('<b> Agent Signature</b>');
    });
  });

  test('TC05 - Cell phone without formatting is not accepted', async ({ acquire }) => {
    const app = await goToApplication(acquire);

    const answers = { ...pageData(INSURED_PAGE) };
    answers['Insured.CellPhone'] = data.negative.cellPhoneWithoutFormatting;
    await app.answerPage(answers);
    const page = await app.continue();

    // stays on the same page with an error on the phone field
    await page.expectBreadcrumbTitle(INSURED_PAGE);
    await page.expectQuestionError('Insured.CellPhone', /at least 14 characters/i);
  });

  test('TC06 - Occupation is mandatory when the insured is employed', async ({ acquire }) => {
    const app = await goToApplication(acquire);

    // Insured.IsEmployed = Yes brings up Occupation, leave it empty
    const answers = { ...pageData(INSURED_PAGE) };
    delete answers['Insured.Occupation'];
    await app.answerPage(answers);
    const page = await app.continue();

    await page.expectBreadcrumbTitle(INSURED_PAGE);
    await page.expectQuestionError('Insured.Occupation', /required/i);
  });

  test('TC07 - Primary beneficiary needs a last name', async ({ acquire }) => {
    const app = await goToApplication(acquire);
    await fillPageAndContinue(app, INSURED_PAGE);
    await fillPageAndContinue(app, OWNER_PAGE);

    const beneficiaries = pageData(BENEFICIARY_PAGE)['BenePrimary.DesignationsGroup'] as Record<string, string>[];
    const beneficiary = { ...beneficiaries[0] };
    delete beneficiary['BenePrimary.LastName'];
    await app.list('BenePrimary.DesignationsGroup').addRecord(beneficiary);
    const page = await app.continue();

    // error is reported against row 1 of the beneficiary list
    await page.expectBreadcrumbTitle(BENEFICIARY_PAGE);
    await page.expectQuestionError('BenePrimary.LastName', /row 1: .*required/i);
  });

  test('TC08 - Owner name and address are mandatory even when the insured is the owner', async ({ acquire }) => {
    const app = await goToApplication(acquire);
    await fillPageAndContinue(app, INSURED_PAGE);

    // only say the insured is the owner, nothing else
    await app.answerPage({ 'Insured.IsPolicyOwner': 'Yes' });
    const page = await app.continue();

    await page.expectBreadcrumbTitle(OWNER_PAGE);
    await page.expectQuestionError('Owner.FirstName', /required/i);
    await page.expectQuestionError('Owner.LastName', /required/i);
    await page.expectQuestionError('Owner.AddressLine1', /required/i);
    await page.expectQuestionError('Owner.City', /required/i);
    await page.expectQuestionError('Owner.State', /required/i);
    await page.expectQuestionError('Owner.ZipCode', /required/i);
  });
});
