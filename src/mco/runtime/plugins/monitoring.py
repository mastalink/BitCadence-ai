"""The limited plugin evidence that travels with the runtime heartbeat."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .contract import Contract, Name, Text


ProbeCommand = Literal["status", "health"]
FAILURE_THRESHOLD = 3


class ProbeObservation(Contract):
    health: Literal["pending", "ok", "degraded", "error"]
    consecutive_failures: Annotated[int, Field(ge=0)]
    needs_you: list[Text] = Field(max_length=32)

    @model_validator(mode="after")
    def consistent_result(self) -> ProbeObservation:
        if (self.health == "error") != (self.consecutive_failures > 0):
            raise ValueError("failure count does not match probe health")
        if self.health == "pending" and self.needs_you:
            raise ValueError("an unrun probe has no attention items")
        return self


class PluginMonitoring(Contract):
    version: Literal["bitcadence.plugin-monitoring/1"] = Field(alias="schema")
    plugins: dict[Name, dict[ProbeCommand, ProbeObservation]]


PENDING_PROBE = ProbeObservation(health="pending", consecutive_failures=0, needs_you=[])
