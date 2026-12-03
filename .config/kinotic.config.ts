import type { KinoticProjectConfig } from '@kinotic-ai/app-api'

const config: KinoticProjectConfig = {
  organizationId: "devyn-randell",
  applicationId: "cnc-studio",
  projectId: "cnc-studio-cnc-studio",
  entitiesPaths: [
    {
      path: "packages/domain/model",
      repositoryPath: "packages/domain/repositories",
      mirrorFolderStructure: true
    }
  ],
  fileExtensionForImports: ".js",
  validate: false
}

export default config
