import { createFlow } from '@builderbot/bot';
import { welcomeFlow, audioFlow } from './audioFlow.js';

export default createFlow([welcomeFlow, audioFlow]);