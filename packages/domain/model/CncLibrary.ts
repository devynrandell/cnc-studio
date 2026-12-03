import { Entity, Id, MultiTenancyType, NotIndexed, TenantId } from '@kinotic-ai/persistence'

/** A person's materials, bit rack and machine profile. */
@Entity(MultiTenancyType.SHARED)
export class CncLibrary {
  @Id
  public id: string = 'library'
  @TenantId
  public tenantId: string | null = null
  public updated: number = 0
  @NotIndexed
  public dataJson: string = '{}'
}
