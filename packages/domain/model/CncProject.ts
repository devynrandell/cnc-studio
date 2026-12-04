import { Entity, Id, MultiTenancyType, NotIndexed, TenantId, Text } from '@kinotic-ai/persistence'

/** One design. Large or free-form parts are kept as JSON text that isn't indexed. */
@Entity(MultiTenancyType.SHARED)
export class CncProject {
  @Id
  public id: string = ''
  @TenantId
  public tenantId: string | null = null
  @Text
  public name: string = ''
  public created: number = 0
  public updated: number = 0
  public objectType: string | null = null
  public material: string | null = null
  public status: string = 'new'
  @NotIndexed
  public specJson: string | null = null
  @NotIndexed
  public stateJson: string | null = null
  @NotIndexed
  public paramsJson: string | null = null
  @NotIndexed
  public conversationJson: string | null = null
  @NotIndexed
  public thumbnail: string | null = null
  @NotIndexed
  public reliefJson: string | null = null
  /** a 3D CAD (Advanced) document: the feature list, imported files included */
  @NotIndexed
  public cad3dJson: string | null = null
}
