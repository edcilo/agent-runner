import type { Octokit } from "octokit";
import type { Config } from "../config/config.js";
import type { RepoRef } from "./issues.js";
import { repoMessages } from "../orchestrator/messages.js";

export type StatusKey = keyof Config["statuses"];

export interface StatusField {
  projectId: string;
  fieldId: string;
  options: { id: string; name: string }[];
}

export interface ProjectGateway {
  getStatusField(owner: string, number: number): Promise<StatusField>;
  /** `itemId` es undefined si el issue no está en el Project. */
  findIssueItem(issueNumber: number, projectId: string): Promise<{ issueId: string; itemId: string | undefined }>;
  addItem(projectId: string, contentId: string): Promise<string>;
  setStatus(projectId: string, itemId: string, fieldId: string, optionId: string): Promise<void>;
}

export interface Board {
  moveIssue(issueNumber: number, status: StatusKey): Promise<void>;
}

export function resolveStatusOption(field: StatusField, name: string): string {
  const option = field.options.find((candidate) => candidate.name === name);
  if (!option) {
    const available = field.options.map((candidate) => candidate.name).join(", ");
    throw new Error(repoMessages().errors.noColumn(name, available));
  }
  return option.id;
}

export function createBoard(
  gateway: ProjectGateway,
  project: { owner: string; number: number },
  statuses: Config["statuses"],
): Board {
  // Los IDs de las columnas cambian si se reemplazan; se resuelven una vez por ejecución.
  let statusField: Promise<StatusField> | undefined;

  return {
    async moveIssue(issueNumber, status) {
      statusField ??= gateway.getStatusField(project.owner, project.number);
      const field = await statusField;
      const optionId = resolveStatusOption(field, statuses[status]);

      const { issueId, itemId } = await gateway.findIssueItem(issueNumber, field.projectId);
      const targetItemId = itemId ?? (await gateway.addItem(field.projectId, issueId));
      await gateway.setStatus(field.projectId, targetItemId, field.fieldId, optionId);
    },
  };
}

const STATUS_FIELD_QUERY = /* GraphQL */ `
  query ($owner: String!, $number: Int!) {
    repositoryOwner(login: $owner) {
      ... on ProjectV2Owner {
        projectV2(number: $number) {
          id
          field(name: "Status") {
            ... on ProjectV2SingleSelectField {
              id
              options { id name }
            }
          }
        }
      }
    }
  }
`;

const ISSUE_ITEMS_QUERY = /* GraphQL */ `
  query ($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        id
        projectItems(first: 50) {
          nodes { id project { id } }
        }
      }
    }
  }
`;

const ADD_ITEM_MUTATION = /* GraphQL */ `
  mutation ($projectId: ID!, $contentId: ID!) {
    addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
      item { id }
    }
  }
`;

const SET_STATUS_MUTATION = /* GraphQL */ `
  mutation ($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
    updateProjectV2ItemFieldValue(
      input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: { singleSelectOptionId: $optionId } }
    ) {
      projectV2Item { id }
    }
  }
`;

interface StatusFieldResponse {
  repositoryOwner: {
    projectV2?: {
      id: string;
      field: { id?: string; options?: { id: string; name: string }[] } | null;
    } | null;
  } | null;
}

interface IssueItemsResponse {
  repository: {
    issue: { id: string; projectItems: { nodes: { id: string; project: { id: string } }[] } } | null;
  } | null;
}

interface AddItemResponse {
  addProjectV2ItemById: { item: { id: string } };
}

export function createProjectGateway(octokit: Octokit, { owner, repo }: RepoRef): ProjectGateway {
  return {
    async getStatusField(projectOwner, number) {
      const data = await octokit.graphql<StatusFieldResponse>(STATUS_FIELD_QUERY, { owner: projectOwner, number });
      const project = data.repositoryOwner?.projectV2;
      if (!project) throw new Error(repoMessages().errors.noProject(number, projectOwner));

      const { id: fieldId, options } = project.field ?? {};
      if (!fieldId || !options) {
        throw new Error(repoMessages().errors.noStatusField(number));
      }
      return { projectId: project.id, fieldId, options };
    },

    async findIssueItem(number, projectId) {
      const data = await octokit.graphql<IssueItemsResponse>(ISSUE_ITEMS_QUERY, { owner, repo, number });
      const issue = data.repository?.issue;
      if (!issue) throw new Error(repoMessages().errors.noIssue(number, `${owner}/${repo}`));

      const item = issue.projectItems.nodes.find((node) => node.project.id === projectId);
      return { issueId: issue.id, itemId: item?.id };
    },

    async addItem(projectId, contentId) {
      const data = await octokit.graphql<AddItemResponse>(ADD_ITEM_MUTATION, { projectId, contentId });
      return data.addProjectV2ItemById.item.id;
    },

    async setStatus(projectId, itemId, fieldId, optionId) {
      await octokit.graphql(SET_STATUS_MUTATION, { projectId, itemId, fieldId, optionId });
    },
  };
}
