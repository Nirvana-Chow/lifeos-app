import {handleDirectAgentRequest} from '../../../../../src/agent-api/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = handleDirectAgentRequest;
export const POST = handleDirectAgentRequest;
export const PATCH = handleDirectAgentRequest;
