/**
 * The answer panel: a question box on a repository's home and on the Company Brain, and the answer
 * to the question last asked there. Every statement lists the entries it rests on, each opening as
 * it was when the question was asked. Without AI the answer is the matching entries themselves.
 * Everything comes from core/answers as the signed-in person.
 */
import { ERROR_CODES, PlaybookError, type Actor } from '@playbook/contracts';
import {
  aiGateway,
  appDatabase,
  getAnswer,
  type AnswerScope,
  type AnswerView,
} from '@playbook/core';
import { Panel, Section, SourceItem, formatDate } from '../../ui';
import { AskQuestionForm } from './ask-form';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether AI is connected. Any problem reading it counts as not connected. */
function aiConnected(): boolean {
  try {
    return aiGateway().isConnected();
  } catch (error) {
    if (!(error instanceof PlaybookError)) console.error(error);
    return false;
  }
}

/** The answer named in the address, if it is the person's own and asked here; nothing otherwise. */
async function answerFor(
  actor: Actor,
  scope: AnswerScope,
  answerId: string | undefined,
): Promise<AnswerView | null> {
  if (!answerId || !UUID.test(answerId)) return null;
  try {
    const answer = await getAnswer(appDatabase(), actor, { answerId });
    return answer.scope.kind === scope.kind && answer.scope.repositoryId === scope.repositoryId
      ? answer
      : null;
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
}

function Answer({ answer, where }: { answer: AnswerView; where: string }) {
  return (
    <section
      id="answer"
      aria-labelledby="answer-heading"
      className="space-y-3 border-t border-line pt-4"
    >
      <div>
        <h3 id="answer-heading" className="text-base font-semibold text-ink">
          Answer
        </h3>
        <p className="text-sm text-ink-muted">
          To “<span data-user-content>{answer.question}</span>”, asked {formatDate(answer.askedAt)}
        </p>
      </div>
      {answer.insufficient ? (
        <p role="status" className="text-base text-ink">
          {answer.message} Nothing you can read in {where} answers it. Try other words, or a
          narrower question.
        </p>
      ) : answer.aiUsed ? (
        <>
          <p className="text-sm text-ink-muted">
            Written by AI from the entries cited. Open a source to check a statement.
          </p>
          <ol className="space-y-3" aria-label="Statements">
            {answer.statements.map((statement, i) => (
              <li key={i} className="space-y-1.5 rounded-lg border border-line bg-surface p-3">
                <p className="text-base text-ink" data-user-content>
                  {statement.text}
                </p>
                <ul className="space-y-1" aria-label="Sources">
                  {statement.resolvedSources.map((source, j) => (
                    <SourceItem key={j} source={source} />
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <p className="text-sm text-ink-muted">
            The entries that match your question, best match first. Each opens as it was when you
            asked.
          </p>
          <ul className="space-y-1.5" aria-label="Matching entries">
            {answer.statements.flatMap((statement, i) =>
              statement.resolvedSources.map((source, j) => (
                <SourceItem key={`${i}-${j}`} source={source} />
              )),
            )}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * The panel for one repository (by its home screen) or for the organisation's Company Brain.
 * `answerId` is the `answer` address parameter: the answer just given.
 */
export async function AnswerPanel({
  actor,
  scope,
  answerId,
}: {
  actor: Actor;
  scope: AnswerScope;
  answerId?: string;
}) {
  const answer = await answerFor(actor, scope, answerId);
  const where = scope.kind === 'brain' ? 'the Company Brain' : 'this repository';
  const connected = aiConnected();
  return (
    <Section
      title="Ask a question"
      description={`Answers come only from what you can read in ${where}. Every statement links to the entries it comes from.`}
    >
      <Panel className="space-y-4">
        {connected ? null : (
          <p className="text-sm text-ink-muted">
            {ERROR_CODES.AI_NOT_CONNECTED.message} You will see the entries that match your
            question, each with a link.
          </p>
        )}
        <AskQuestionForm
          scopeKind={scope.kind}
          repositoryId={scope.repositoryId}
          {...(answer ? { defaultQuestion: answer.question } : {})}
          hint={
            scope.kind === 'brain'
              ? 'For example: which suppliers are critical to us?'
              : 'For example: who approves a large discount?'
          }
        />
        {answer ? <Answer answer={answer} where={where} /> : null}
      </Panel>
    </Section>
  );
}
