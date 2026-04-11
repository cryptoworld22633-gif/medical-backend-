/**
 * Agent State Machine - Phase 1 Architecture
 *
 * Defines valid state transitions for the medical agent reasoning loop.
 * States: idle → planning → tool_calling → reasoning → completed | error
 *
 * Each transition is logged to the audit trail for observability.
 */

// Valid state transitions - each state can only transition to listed next states
const STATES = {
  idle: ['planning'],              // Initial state, only starts planning
  planning: ['tool_calling', 'reasoning', 'completed', 'error'],  // After planning, may call tools or complete
  tool_calling: ['reasoning', 'planning', 'error'],               // After tool execution, reasoning or more planning
  reasoning: ['planning', 'completed', 'error'],                  // After reasoning, may plan more or complete
  completed: [],                   // Terminal state - no further transitions
  error: []                        // Terminal state - no further transitions
};

// State descriptions for logging/debugging
const STATE_DESCRIPTIONS = {
  idle: 'Agent initialized, waiting for user input',
  planning: 'Agent analyzing input and deciding on tool usage strategy',
  tool_calling: 'Agent executing medical tools (symptom analysis, drug check, etc.)',
  reasoning: 'Agent synthesizing tool results into medical advice',
  completed: 'Agent finished, response delivered to user',
  error: 'Agent encountered an error, stopped execution'
};

/**
 * Transition to a new state with validation and audit logging
 * @param {string} currentState - Current agent state
 * @param {string} newState - Target state to transition to
 * @param {object} agentState - The full agent state object (will be mutated)
 * @param {function} auditLog - Audit logging function from safety.js
 * @returns {string} The new state
 * @throws {Error} If transition is invalid
 */
function transition(currentState, newState, agentState, auditLog) {
  // Validate transition is allowed
  if (!STATES[currentState]) {
    throw new Error(`Unknown current state: ${currentState}`);
  }

  if (!STATES[currentState].includes(newState)) {
    throw new Error(`Invalid transition: ${currentState} → ${newState}. Valid: ${STATES[currentState].join(', ')}`);
  }

  // Update state
  const previousState = agentState.status;
  agentState.status = newState;
  agentState.updatedAt = new Date().toISOString();

  // Log to audit trail if auditLog provided
  if (auditLog) {
    auditLog(agentState.sessionId, 'state_change', {
      from: previousState,
      to: newState,
      step: agentState.stepCount,
      description: STATE_DESCRIPTIONS[newState]
    });
  }

  return newState;
}

/**
 * Check if a state is terminal (completed or error)
 * @param {string} state - State to check
 * @returns {boolean}
 */
function isTerminal(state) {
  return state === 'completed' || state === 'error';
}

/**
 * Get valid next states for a given state
 * @param {string} state - Current state
 * @returns {string[]} Array of valid next states
 */
function getValidTransitions(state) {
  return STATES[state] || [];
}

module.exports = {
  STATES,
  STATE_DESCRIPTIONS,
  transition,
  isTerminal,
  getValidTransitions
};