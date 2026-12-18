export { canvasToolName, USE_TOOL_TOOL } from "../../shared/tool-title.ts";
import { ROOM_CANVAS_TOOL, ROOM_HISTORY_TOOL, ROOM_REACT_TOOL, ROOM_TAG_TOOL } from "../../shared/rooms.ts";
import { ROOM_EDIT_TOOL, ROOM_READ_TOOL, ROOM_RUN_TOOL } from "../../shared/room-workspace.ts";
import { USE_TOOL_TOOL } from "../../shared/tool-title.ts";

export const USAGE_STATS_TOOL = "usage_stats";
export const PLAN_USAGE_TOOL = "plan_usage";
export const PLAN_USAGE_ALERT_TOOL = "plan_usage_alert";
export const PROFILES_TOOL = "profiles";
export const TITLE_CONVERSATION_TOOL = "title_conversation";
export const LAND_TOOL = "land";
/** Brings a plugin that loads on request into the conversation: its instructions, and the names of its tools, which run through use_tool. */
export const PLUGIN_LOAD_TOOL = "plugin_load";

/** Answers with the guide a plugin's plugin.json names: how to work with the plugin, at more length than its line of the instructions. */
export const PLUGIN_GUIDE_TOOL = "plugin_guide";

/** None of them changes files or runs commands for the agent, so none is worth a permission prompt. */
export const PRE_ALLOWED_CANVAS_TOOLS = ["show", "ask", "when_done", USAGE_STATS_TOOL, PLAN_USAGE_TOOL, PLAN_USAGE_ALERT_TOOL, PROFILES_TOOL, TITLE_CONVERSATION_TOOL, USE_TOOL_TOOL, PLUGIN_GUIDE_TOOL, ROOM_HISTORY_TOOL, ROOM_CANVAS_TOOL, ROOM_TAG_TOOL, ROOM_REACT_TOOL];

/** All of the canvas server a room's agent gets: what its pages, questions and room need, and nothing that reaches past the room. */
export const ROOM_CANVAS_TOOLS = ["show", "ask", ROOM_HISTORY_TOOL, ROOM_CANVAS_TOOL, ROOM_TAG_TOOL, ROOM_REACT_TOOL];

/** All an agent you brought to work in a room's workspace has: the canvas here, and that workspace, where the room's machine decides what it may do. */
export const ROOMS_WORKSPACE_CANVAS_TOOLS = ["show", "ask", ROOM_READ_TOOL, ROOM_EDIT_TOOL, ROOM_RUN_TOOL];

export const APP_TOOLS = ["app_open", "apply", "app_state", "app_run"];

/** The canvas server's own tools, whose names a plugin's tools can't take. */
export const BUILT_IN_CANVAS_TOOLS = [...new Set([...PRE_ALLOWED_CANVAS_TOOLS, ...ROOMS_WORKSPACE_CANVAS_TOOLS, ...APP_TOOLS, LAND_TOOL, PLUGIN_LOAD_TOOL])];
