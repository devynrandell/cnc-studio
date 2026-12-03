import { Entity, Id, MultiTenancyType, NotIndexed, TenantId } from '@kinotic-ai/persistence'

/** A toolpath plan (G-code, checks, preview) or a run of one on the machine. */
@Entity(MultiTenancyType.SHARED)
export class CncJob {
  @Id
  public id: string = ''
  @TenantId
  public tenantId: string | null = null
  public projectId: string | null = null
  public created: number = 0
  public kind: string = 'plan'
  public status: string = ''
  public ok: boolean | null = null
  public files: string[] = []
  public material: string | null = null
  public estTimeS: number | null = null
  public finished: number | null = null
  @NotIndexed
  public notes: string | null = null
  @NotIndexed
  public reportJson: string | null = null
  @NotIndexed
  public gcodeJson: string | null = null
  @NotIndexed
  public preview: string | null = null
}
