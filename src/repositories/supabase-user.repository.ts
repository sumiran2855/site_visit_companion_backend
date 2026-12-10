import type { SupabaseClient } from '@supabase/supabase-js';
import type { IUserRepository } from './interfaces/user.repository.interface.js';
import type { IProfile, OptionalUpdate } from '../types/models.js';
import type { UserRoleType, SignupStatusType } from '../types/roles.js';
import { SupabaseClientProvider } from '../database/supabase.client.js';

export class SupabaseUserRepository implements IUserRepository {
  private readonly client: SupabaseClient;

  constructor(client?: SupabaseClient) {
    this.client = client ?? SupabaseClientProvider.getInstance().getAdminClient();
  }

  public async findById(id: string): Promise<IProfile | null> {
    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !data) return null;
    const meta = await this.getDeactivationMeta(String(data['id']));
    return this.mapToProfile(data, meta);
  }

  public async findByEmail(email: string): Promise<IProfile | null> {
    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .ilike('email', email.trim())
      .limit(1);

    if (error || !data || data.length === 0) return null;
    const meta = await this.getDeactivationMeta(String(data[0]['id']));
    return this.mapToProfile(data[0], meta);
  }

  public async findAllByCompanyId(companyId: string): Promise<IProfile[]> {
    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('company_id', companyId);

    if (error || !data) return [];
    const metaMap = await this.getDeactivationMetaMap();
    return data.map((d) => this.mapToProfile(d, metaMap.get(String(d['id']))));
  }

  public async findAll(): Promise<IProfile[]> {
    const { data, error } = await this.client
      .from('profiles')
      .select('*');

    if (error || !data) return [];
    const metaMap = await this.getDeactivationMetaMap();
    return data.map((d) => this.mapToProfile(d, metaMap.get(String(d['id']))));
  }

  public async create(profile: Omit<IProfile, 'createdAt' | 'updatedAt'>): Promise<IProfile> {
    const insertPayload: Record<string, unknown> = {
      id: profile.id,
      email: profile.email,
      first_name: profile.firstName,
      last_name: profile.lastName,
      middle_name: profile.middleName ?? null,
      requested_company: profile.requestedCompany ?? null,
      company_id: profile.companyId,
      role: this.toDbRole(profile.role),
      approval_status: profile.approvalStatus,
    };

    const { data, error } = await this.client
      .from('profiles')
      .insert(insertPayload)
      .select('*')
      .single();

    if (error) throw new Error(`Failed to create profile: ${error.message}`);
    return this.mapToProfile(data);
  }

  public async update(id: string, updates: OptionalUpdate<IProfile>): Promise<IProfile> {
    const dbUpdates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (updates.firstName !== undefined) dbUpdates['first_name'] = updates.firstName;
    if (updates.lastName !== undefined) dbUpdates['last_name'] = updates.lastName;
    if (updates.middleName !== undefined) dbUpdates['middle_name'] = updates.middleName;
    if (updates.requestedCompany !== undefined) dbUpdates['requested_company'] = updates.requestedCompany;
    if (updates.companyId !== undefined) dbUpdates['company_id'] = updates.companyId;
    if (updates.role !== undefined) dbUpdates['role'] = this.toDbRole(updates.role);
    if (updates.approvalStatus !== undefined) dbUpdates['approval_status'] = updates.approvalStatus;

    const { data, error } = await this.client
      .from('profiles')
      .update(dbUpdates)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw new Error(`Failed to update profile: ${error.message}`);

    const hasDeactivationUpdate =
      updates.isDeactivated !== undefined || updates.deactivatedAt !== undefined;
    const meta = hasDeactivationUpdate
      ? await this.updateDeactivationMeta(id, updates.isDeactivated, updates.deactivatedAt)
      : await this.getDeactivationMeta(id);

    return this.mapToProfile(data, meta);
  }

  public async updateRole(id: string, role: UserRoleType): Promise<IProfile> {
    return this.update(id, { role });
  }

  public async updateApprovalStatus(id: string, status: SignupStatusType): Promise<IProfile> {
    return this.update(id, { approvalStatus: status });
  }

  public async delete(id: string): Promise<boolean> {
    const { error } = await this.client
      .from('profiles')
      .delete()
      .eq('id', id);

    return !error;
  }

  private toDbRole(role: UserRoleType): 'standard' | 'company_admin' | 'super_admin' {
    if (role === 'super_admin') return 'super_admin';
    if (role === 'company_admin' || role === 'admin') return 'company_admin';
    return 'standard';
  }

  private extractDeactivationMeta(appMetadata: Record<string, unknown> | undefined): {
    isDeactivated?: boolean;
    deactivatedAt?: string | null;
  } {
    if (!appMetadata) return {};
    return {
      isDeactivated: Boolean(appMetadata['is_deactivated']),
      deactivatedAt: appMetadata['deactivated_at'] ? String(appMetadata['deactivated_at']) : null,
    };
  }

  private async getDeactivationMeta(userId: string): Promise<{
    isDeactivated?: boolean;
    deactivatedAt?: string | null;
  }> {
    const { data, error } = await this.client.auth.admin.getUserById(userId);
    if (error || !data?.user) return {};
    return this.extractDeactivationMeta(data.user.app_metadata as Record<string, unknown> | undefined);
  }

  private async getDeactivationMetaMap(): Promise<
    Map<string, { isDeactivated?: boolean; deactivatedAt?: string | null }>
  > {
    const metaMap = new Map<string, { isDeactivated?: boolean; deactivatedAt?: string | null }>();
    const { data, error } = await this.client.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error || !data?.users) return metaMap;
    for (const user of data.users) {
      metaMap.set(
        user.id,
        this.extractDeactivationMeta(user.app_metadata as Record<string, unknown> | undefined)
      );
    }
    return metaMap;
  }

  private async updateDeactivationMeta(
    userId: string,
    isDeactivated?: boolean,
    deactivatedAt?: Date | null
  ): Promise<{ isDeactivated?: boolean; deactivatedAt?: string | null }> {
    const { data: userData, error: fetchError } = await this.client.auth.admin.getUserById(userId);
    if (fetchError || !userData?.user) {
      throw new Error(`Failed to load auth user for deactivation update: ${fetchError?.message ?? 'User not found'}`);
    }

    const nextAppMeta: Record<string, unknown> = {
      ...(userData.user.app_metadata ?? {}),
    };
    if (isDeactivated !== undefined) {
      nextAppMeta['is_deactivated'] = isDeactivated;
    }
    if (deactivatedAt !== undefined) {
      nextAppMeta['deactivated_at'] = deactivatedAt
        ? deactivatedAt instanceof Date
          ? deactivatedAt.toISOString()
          : new Date(deactivatedAt).toISOString()
        : null;
    }

    const { error: updateError } = await this.client.auth.admin.updateUserById(userId, {
      app_metadata: nextAppMeta,
    });
    if (updateError) {
      throw new Error(`Failed to update profile deactivation state: ${updateError.message}`);
    }

    return this.extractDeactivationMeta(nextAppMeta);
  }

  private mapToProfile(
    data: Record<string, unknown>,
    meta?: { isDeactivated?: boolean; deactivatedAt?: string | null }
  ): IProfile {
    const rawRole = String(data['role'] ?? 'user');
    const role: UserRoleType =
      rawRole === 'admin' || rawRole === 'super_admin' || rawRole === 'company_admin'
        ? 'admin'
        : 'user';

    const rawDeactivatedAt = data['deactivated_at'] ?? meta?.deactivatedAt;

    return {
      id: String(data['id']),
      email: String(data['email'] ?? ''),
      firstName: String(data['first_name'] ?? ''),
      lastName: String(data['last_name'] ?? ''),
      middleName: data['middle_name'] ? String(data['middle_name']) : null,
      requestedCompany: data['requested_company'] ? String(data['requested_company']) : null,
      companyId: data['company_id'] ? String(data['company_id']) : null,
      role,
      approvalStatus: (data['approval_status'] as SignupStatusType) ?? 'pending',
      isDeactivated: Boolean(data['is_deactivated'] ?? meta?.isDeactivated),
      deactivatedAt: rawDeactivatedAt ? new Date(String(rawDeactivatedAt)) : null,
      createdAt: new Date(String(data['created_at'])),
      updatedAt: new Date(String(data['updated_at'])),
    };
  }
}