// @st/protocol 公共出口。协议版本常量是解耦双方的唯一握手凭据。
export const PHENOMENON_SCHEMA_VERSION = "st.phenomenon.v1" as const;
export const COMPOUND_SCHEMA_VERSION = "st.compound.v1" as const;
export const APPARATUS_SCHEMA_VERSION = "st.apparatus.v1" as const;
export const REACTION_RULE_SCHEMA_VERSION = "st.reaction_rule.v1" as const;
export const SOLUTION_SPECIATION_SCHEMA_VERSION = "st.solution_speciation.v1" as const;
export const BENCH_WORLD_SCHEMA_VERSION = "st.bench_world.v1" as const;
export const OPERATION_EVENT_SCHEMA_VERSION = "st.operation_event.v1" as const;
export const CONTAINER_STATE_SCHEMA_VERSION = "st.container_state.v1" as const;
export const BENCH_SNAPSHOT_SCHEMA_VERSION = "st.bench_snapshot.v1" as const;
export const DEVICE_GRAPH_SCHEMA_VERSION = "st.device_graph.v1" as const;
export const REDOX_COUPLE_SCHEMA_VERSION = "st.redox_couple.v1" as const;

export type { PhenomenonDirective } from "./generated/phenomenon.v1.js";
export type { Compound } from "./generated/compound.v1.js";
export type { Apparatus } from "./generated/apparatus.v1.js";
export type { ReactionRule } from "./generated/reaction_rule.v1.js";
export type { SolutionSpeciation } from "./generated/solution_speciation.v1.js";
export type { BenchWorld } from "./generated/bench_world.v1.js";
export type { OperationEvent } from "./generated/operation_event.v1.js";
export type { ContainerState } from "./generated/container_state.v1.js";
export type { DeviceGraph, Port, Joint, VesselState } from "./generated/device_graph.v1.js";
export type { BenchSnapshot, ContainerSnapshot, SourceRef } from "./generated/bench_snapshot.v1.js";
export type { RedoxCouple } from "./generated/redox_couple.v1.js";

// 现象类别：表现层注册表类型（内联联合，从指令字段提取）。
import type { PhenomenonDirective } from "./generated/phenomenon.v1.js";
export type PhenomenonType = PhenomenonDirective["type"];
