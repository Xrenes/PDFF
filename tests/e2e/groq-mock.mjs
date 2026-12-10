// A stand-in for the Groq API inside the test browser. Answers depend on the
// command (seen in the system prompt) and on special requests used by the tests.

const CODE_ANSWER = [
  '```c',
  '#include <stdio.h>',
  '#include <sys/wait.h>',
  '#include <unistd.h>',
  '',
  'int main(void) {',
  '    pid_t pid = fork();',
  '    if (pid == 0) {',
  '        printf("Child PID: %d\\n", getpid());',
  '        return 0;',
  '    }',
  '    wait(NULL);',
  '    printf("Parent: child finished\\n");',
  '    return 0;',
  '}',
  '```',
].join('\n');

const FIX_ANSWER = [
  '```c',
  '#include <stdio.h>',
  '',
  'int main(void) {',
  '    for (int i = 1; i <= 5; i++) {',
  '        printf("%d\\n", i);',
  '    }',
  '    return 0;',
  '}',
  '```',
  'Changed i < 5 to i <= 5 and added the missing semicolon.',
].join('\n');

const EXPLAIN_ANSWER = 'A process is a running program with its own memory. A thread runs inside a process and '
  + 'shares that memory with the other threads of the same process, so threads are cheaper to create and to switch between.';

const PLAIN_ANSWER = 'FCFS runs processes in arrival order; Round Robin gives each one a time slice in turn.';
const SLOW_MS = 6000;

function sse(text) {
  const chunks = text.match(/[\s\S]{1,16}/g) ?? [];
  const events = chunks.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  return `${events.join('')}data: [DONE]\n\n`;
}

/** A change request: the program sent, counting to 10 and returning 0. */
function changeAnswer(user) {
  const program = /Program to change:\n```\n([\s\S]*?)\n```/.exec(user)?.[1] ?? '';
  const lines = program.replace('i < 5', 'i < 10').split('\n');
  const end = lines.lastIndexOf('}');
  if (end !== -1) lines.splice(end, 0, '  return 0;');
  return `\`\`\`c\n${lines.join('\n')}\n\`\`\``;
}

function pickAnswer(body) {
  const system = body.messages?.[0]?.content ?? '';
  const user = body.messages?.at(-1)?.content ?? '';
  if (/Request: auth error/.test(user)) return { status: 401 };
  if (/Request: slow/.test(user)) return { delay: SLOW_MS, text: 'too late' };
  if (/Program to change:/.test(user)) return { text: changeAnswer(user) };
  if (/Code to fix/.test(user)) return { text: FIX_ANSWER };
  if (/Text to explain/.test(user)) return { text: EXPLAIN_ANSWER };
  if (/compilable program/.test(system)) return { text: CODE_ANSWER };
  return { text: PLAIN_ANSWER };
}

const wait = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms).unref();
});

/** Routes every api.groq.com request of the browser context to canned answers. */
export async function mockGroq(context, log) {
  await context.route('https://api.groq.com/**', async (route) => {
    const request = route.request();
    try {
      if (request.url().endsWith('/models')) {
        await route.fulfill({
          json: { data: [{ id: 'llama-3.3-70b-versatile', active: true }, { id: 'openai/gpt-oss-120b', active: true }] },
        });
        return;
      }
      const body = JSON.parse(request.postData() ?? '{}');
      log.push({ auth: request.headers().authorization, body });
      const answer = pickAnswer(body);
      if (answer.delay) await wait(answer.delay);
      if (answer.status) {
        await route.fulfill({ status: answer.status, contentType: 'application/json', body: '{"error":{"message":"Invalid API Key"}}' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse(answer.text) });
    } catch (error) {
      // Only expected when the page already gave up on the request (the user pressed Stop).
      if (!/closed|abort|handled/i.test(String(error?.message))) throw error;
    }
  });
}
