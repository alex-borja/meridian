# Meridian > Domain Model

<!-- prettier-ignore -->
> | [🏠️](../README.md) | **00 · Domain** | [01 · Requirements](../01-requirements/README.md) | [02 · Analysis](../02-analysis/README.md) | [03 · Design](../03-design/README.md) | [04 · Implementation](../04-implementation/README.md) | [05 · Quality](../05-quality/README.md) |
> |---|---|---|---|---|---|---|

## Business Problem

Independent services keep their own copy of the entities they care about and learn about changes through facts announced by other services. Facts can arrive more than once, out of order, or before the entity or preceding step they depend on is known, yet each consuming service must arrive at the right state according to the consistency mode governing each event type. Facts that cannot be used are set aside for an operator to review and re-evaluate.

## 1. Domain Model

![Domain Model](domain-model.svg)

Source: [domain-model.puml](domain-model.puml)

## 2. Entity States

![Domain Event states](entity-states/domain-event.svg)

Source: [domain-event.puml](entity-states/domain-event.puml)

![Deferral states](entity-states/deferral.svg)

Source: [deferral.puml](entity-states/deferral.puml)

![Published fact states](entity-states/published-fact.svg)

Source: [published-fact.puml](entity-states/published-fact.puml)

## Domain Glossary

| Concept             | Description                                                                                        | Characteristics                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Domain Event        | A fact announced by a service stating that something changed in the business.                      | Has a type, a unique identity, an emission time, an optional version, and announces one entity change.                             |
| Event Type          | The agreed definition of the content a kind of fact must carry.                                    | A fact whose content does not match its type is unusable; governed by a consistency mode.                                          |
| Consistency Mode    | The rule set governing how a consuming service evaluates incoming facts for an event type.         | Idempotent (apply once), Latest-Wins (newest state per aspect prevails), or Ordered (sequential steps wait for their predecessor). |
| Producer Service    | A service that announces facts about the entities it owns.                                         | Announces a fact only for changes it has made.                                                                                     |
| Consumer Service    | A service that receives facts and applies them to its own data.                                    | Keeps its own judgement of facts and entities.                                                                                     |
| Entity              | A business object (for example an assignment or a student) whose state is tracked across services. | Identified by type and identity; has one or more aspects.                                                                          |
| Entity Aspect       | An independently tracked facet of an entity.                                                       | Recency is judged per aspect.                                                                                                      |
| Entity Change       | What a fact says happened to an entity.                                                            | Is an Upsert, a Deletion or a Domain Action.                                                                                       |
| Upsert              | A change that creates or updates an entity.                                                        | May re-create a deleted entity if strictly later than its deletion.                                                                |
| Deletion            | A change that removes an entity.                                                                   | Prevents any earlier or simultaneous fact from bringing the entity back.                                                           |
| Domain Action       | A change that records a business action on an entity without creating or deleting it.              | Judged under the active consistency mode like any other change.                                                                    |
| Latest Applied Fact | The most recent fact a consumer has applied to an entity aspect.                                   | Defines when and in which version or step the aspect last changed.                                                                 |
| Deletion Record     | The consumer's note that an entity was deleted and when.                                           | Blocks facts emitted at or before the deletion.                                                                                    |
| Prerequisite        | An entity or preceding ordered step that must already be known before a change can be applied.     | A change with an unknown prerequisite waits.                                                                                       |
| Quarantined Event   | A fact set aside because it cannot be applied.                                                     | Has a reason and an occurrence count; unique per consumer and fact; stays available for review.                                    |
| Quarantine Reason   | The reason a fact was set aside, with the last failure text.                                       | Unknown event type, invalid content, handling failure, or waiting limit reached.                                                   |
| Replay              | An operator's request to re-evaluate a quarantined fact.                                           | Marks the fact as replayed unless it is set aside again.                                                                           |
| Deferral            | A fact held until its prerequisite is known or a retry is due.                                     | Unique per consumer and fact; waits on a prerequisite or on a time; set aside when attempts run out.                               |
| Published Fact      | A fact recorded together with the business change that caused it.                                  | Reaches other services only if the change committed; delivery is retried until accepted or abandoned.                              |

## Business Rules

| Code  | Rule                                                                                                                                                                                                                                                 |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BR-01 | A consuming service applies each fact at most once, however many times it is delivered.                                                                                                                                                              |
| BR-02 | Under latest-wins consistency, when several facts affect the same entity aspect, the most recent one prevails; an older fact arriving later is not applied. A producer-supplied version, when present on both, defines recency before emission time. |
| BR-03 | A deleted entity is not brought back by any fact emitted at or before its deletion; a strictly later fact may re-create it.                                                                                                                          |
| BR-04 | A fact whose required entity or preceding ordered step is not yet known waits until it is applied, for a bounded number of attempts; then it is quarantined.                                                                                         |
| BR-05 | A fact whose content does not match its event type definition is never applied; it is quarantined.                                                                                                                                                   |
| BR-06 | A quarantined fact is recorded once per consuming service and fact identity, stays available for review until replayed or expired, and an already-replayed fact is not replayed again unless quarantined anew.                                       |
| BR-07 | Each consuming service keeps its own judgement of facts and entities, independent of other consumers.                                                                                                                                                |
| BR-08 | Under ordered consistency, a fact whose preceding step for the same entity has not yet been applied is held rather than discarded, and is evaluated once the preceding step is applied.                                                              |
