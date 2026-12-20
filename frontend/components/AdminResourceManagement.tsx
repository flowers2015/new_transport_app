import React, { useState, useEffect, useMemo } from 'react';
import { getApiUrl } from '../utils/apiConfig';
import {
  persianAlphabet,
  holdingCompanies,
  mihanCompanies,
  vehicleTypes,
  fuelTypes,
  vehicleColors,
  vehicleStatuses,
  wheelCounts,
  axleCounts,
  cylinderCounts,
  usageTypes,
  capacities,
  getBrandsForType,
  getModelsForBrand
} from '../utils/vehicleConstants';
import VehicleFormDialog from './VehicleFormDialog';
import JalaliDateInput from './JalaliDateInput';
import IranianPlateInput, { DEFAULT_PLATE_LETTER } from './IranianPlateInput';
import { Vehicle, Branch } from '../types';

// ============================================
// Types
// ============================================
interface CompanyDriver {
  id: string;
  employeeId: string;
  name: string;
  fatherName?: string;
  nationalId: string;
  birthDate?: string;
  idNumber?: string;
  birthPlace?: string;
  issuePlace?: string;
  homePhone?: string;
  workPhone?: string;
  mobile?: string;
  postalCode?: string;
  homeAddress?: string;
  workLocation?: string;
  jobTitle?: string;
  hireDate?: string;
  terminationDate?: string;
  licenseNumber?: string;
  licenseType?: string;
  licenseIssueDate?: string;
  licenseIssuePlace?: string;
  licenseExpiryDate?: string;
  currentVehicleType?: string;
  currentVehiclePlate?: string;
  accountNumber?: string;
  createdAt: string;
  updatedAt: string;
}

interface CompanyVehicle {
  id: string;
  plateNumber: { part1: string; letter: string; part2: string; cityCode: string };
  serialNumber?: string;
  model: string;
  brand?: string;
  vehicleType?: string;
  type?: string;
  branchId?: string;
  branchName?: string;
  holdingCompany?: string;
  mihanCompany?: string;
  vehicleCategory?: string;
  ownerName?: string;
  color?: string;
  usageType?: string;
  engineNumber?: string;
  vehicleTip?: string;
  chassisNumber?: string;
  capacity?: string;
  vin?: string;
  year?: number;
  wheelCount?: number;
  axleCount?: number;
  cylinderCount?: number;
  domainName?: string;
  fuelType?: string;
  vehicleCode?: string;
  status?: string;
  createdAt: string;
  updatedAt: string;
}

interface PersonalDriver {
  id: string;
  nationalId: string;
  name: string;
  mobile: string;
  driverSmartId: string;
  createdAt: string;
  updatedAt?: string;
}

interface PersonalVehicle {
  id: string;
  truckSmartId: string;
  platePart1: string;
  plateLetter: string;
  platePart2: string;
  plateCityCode: string;
  vehicleType: string;
  vehicleUsage?: string;
  formattedPlate?: string;
  createdAt: string;
  updatedAt?: string;
}

type TabType =
  | 'company-drivers'
  | 'company-vehicles'
  | 'personal-drivers'
  | 'personal-vehicles'
  | 'hr-excel'
  | 'driver-payroll'
  | 'bol-cost-excel';

// ============================================
// Main Component
// ============================================
const AdminResourceManagement: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabType>('company-drivers');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 15;

  // Data states
  const [companyDrivers, setCompanyDrivers] = useState<CompanyDriver[]>([]);
  const [companyVehicles, setCompanyVehicles] = useState<CompanyVehicle[]>([]);
  const [personalDrivers, setPersonalDrivers] = useState<PersonalDriver[]>([]);
  const [personalVehicles, setPersonalVehicles] = useState<PersonalVehicle[]>([]);

  // Modal states
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit'>('add');
  const [selectedItem, setSelectedItem] = useState<any>(null);
  
  // Debug: Log modal state changes
  useEffect(() => {
    console.log('🔍 [AdminResourceManagement] Modal State:', {
      showModal,
      modalMode,
      selectedItemId: selectedItem?.id || null,
      activeTab
    });
  }, [showModal, modalMode, selectedItem, activeTab]);

  const headers = {
    'Authorization': `Bearer ${localStorage.getItem('token')}`,
    'Content-Type': 'application/json',
  };

  // ============================================
  // Data Fetching
  // ============================================
  const fetchCompanyDrivers = async (forceRefresh = false) => {
    try {
      // برای admin panel، همه فیلدها را می‌خواهیم (full=true)
      if (forceRefresh) {
        // اگر forceRefresh true باشد، cache را پاک می‌کنیم و دوباره fetch می‌کنیم
        const { apiCache } = await import('../utils/apiCache');
        const cacheKey = `GET:${getApiUrl('drivers?full=true')}`;
        apiCache.invalidate(cacheKey);
      }
      const { cachedFetch } = await import('../utils/apiCache');
      const data = await cachedFetch(getApiUrl('drivers?full=true'), { headers }, 10 * 60 * 1000); // 10 min cache
      setCompanyDrivers(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const fetchCompanyVehicles = async () => {
    try {
      const { cachedFetch } = await import('../utils/apiCache');
      const data = await cachedFetch(getApiUrl('vehicles'), { headers }, 10 * 60 * 1000); // 10 min cache
      setCompanyVehicles(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const fetchPersonalDrivers = async () => {
    try {
      console.log('🔄 [fetchPersonalDrivers] Fetching personal drivers...');
      const { cachedFetch } = await import('../utils/apiCache');
      const data = await cachedFetch(getApiUrl('personal-drivers'), { headers }, 10 * 60 * 1000); // 10 min cache
      console.log('✅ [fetchPersonalDrivers] Received data:', Array.isArray(data) ? data.length : 0, 'drivers');
      setPersonalDrivers(Array.isArray(data) ? data : []);
    } catch (err: any) {
      console.error('❌ [fetchPersonalDrivers] Error:', err);
      setError(err.message);
    }
  };

  const fetchPersonalVehicles = async () => {
    try {
      const { cachedFetch } = await import('../utils/apiCache');
      const data = await cachedFetch(getApiUrl('personal-vehicles'), { headers }, 10 * 60 * 1000); // 10 min cache
      setPersonalVehicles(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const fetchBranches = async () => {
    try {
      const { cachedFetch } = await import('../utils/apiCache');
      const data = await cachedFetch(getApiUrl('branches'), { headers }, 10 * 60 * 1000); // 10 min cache
      setBranches(Array.isArray(data) ? data : []);
    } catch (err: any) {
      console.error('Error fetching branches:', err);
    }
  };

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([
        fetchCompanyDrivers(),
        fetchCompanyVehicles(),
        fetchPersonalDrivers(),
        fetchPersonalVehicles(),
        fetchBranches(),
      ]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchQuery]);

  // ============================================
  // CRUD Operations
  // ============================================
  const handleDelete = async (type: TabType, id: string) => {
    if (!confirm('آیا از حذف این رکورد اطمینان دارید؟')) return;

    try {
      let url = '';
      switch (type) {
        case 'company-drivers':
          url = getApiUrl(`drivers/${id}`);
          break;
        case 'company-vehicles':
          // Vehicles don't have soft delete, just remove from UI
          alert('امکان حذف خودرو شرکتی وجود ندارد');
          return;
        case 'personal-drivers':
          url = getApiUrl(`personal-drivers/${id}`);
          break;
        case 'personal-vehicles':
          url = getApiUrl(`personal-vehicles/${id}`);
          break;
      }

      const res = await fetch(url, { method: 'DELETE', headers });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || 'خطا در حذف');
      }
      
      alert('با موفقیت حذف شد');
      fetchData();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleSave = async (data: any) => {
    try {
      console.log('💾 [AdminResourceManagement] Saving data:', {
        modalMode,
        activeTab,
        selectedItemId: selectedItem?.id || null,
        dataKeys: Object.keys(data)
      });
      
      let url = '';
      let method = modalMode === 'add' ? 'POST' : 'PUT';

      switch (activeTab) {
        case 'company-drivers':
          url = modalMode === 'add' 
            ? getApiUrl('drivers') 
            : getApiUrl(`drivers/${selectedItem.id}`);
          break;
        case 'company-vehicles':
          url = modalMode === 'add' 
            ? getApiUrl('vehicles') 
            : getApiUrl(`vehicles/${selectedItem.id}`);
          break;
        case 'personal-drivers':
          url = modalMode === 'add' 
            ? getApiUrl('personal-drivers') 
            : getApiUrl(`personal-drivers/${selectedItem.id}`);
          break;
        case 'personal-vehicles':
          url = modalMode === 'add' 
            ? getApiUrl('personal-vehicles') 
            : getApiUrl(`personal-vehicles/${selectedItem.id}`);
          break;
      }

      console.log('🌐 [AdminResourceManagement] API Request:', {
        method,
        url,
        dataSample: {
          name: data.name,
          employeeId: data.employeeId,
          nationalId: data.nationalId
        }
      });

      const res = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(data),
      });

      if (!res.ok) {
        const err = await res.json();
        console.error('❌ [AdminResourceManagement] Save failed:', err);
        throw new Error(err.message || 'خطا در ذخیره');
      }

      const responseData = await res.json();
      console.log('✅ [AdminResourceManagement] Save successful:', responseData);

      alert(modalMode === 'add' ? 'با موفقیت ایجاد شد' : 'با موفقیت ویرایش شد');
      
      // بستن modal و reset کردن state قبل از fetch
      setShowModal(false);
      setSelectedItem(null);
      setModalMode('add');
      
      // پاک کردن cache و fetch مجدد داده‌ها
      console.log('🔄 [AdminResourceManagement] Refreshing data for tab:', activeTab);
      if (activeTab === 'company-drivers') {
        const { apiCache } = await import('../utils/apiCache');
        // پاک کردن cache برای drivers?full=true
        const cacheKeyFull = `GET:${getApiUrl('drivers?full=true')}`;
        apiCache.invalidate(cacheKeyFull);
        // همچنین cache برای drivers بدون full=true را هم پاک می‌کنیم
        const cacheKeyWithoutFull = `GET:${getApiUrl('drivers')}`;
        apiCache.invalidate(cacheKeyWithoutFull);
        // fetch مجدد با forceRefresh
        await fetchCompanyDrivers(true);
        console.log('✅ [AdminResourceManagement] Company drivers refreshed');
      } else if (activeTab === 'company-vehicles') {
        const { apiCache } = await import('../utils/apiCache');
        const cacheKey = `GET:${getApiUrl('vehicles')}`;
        apiCache.invalidate(cacheKey);
        await fetchCompanyVehicles();
      } else if (activeTab === 'personal-drivers') {
        const { apiCache } = await import('../utils/apiCache');
        const cacheKey = `GET:${getApiUrl('personal-drivers')}`;
        apiCache.invalidate(cacheKey);
        await fetchPersonalDrivers();
      } else if (activeTab === 'personal-vehicles') {
        const { apiCache } = await import('../utils/apiCache');
        const cacheKey = `GET:${getApiUrl('personal-vehicles')}`;
        apiCache.invalidate(cacheKey);
        await fetchPersonalVehicles();
      }
    } catch (err: any) {
      console.error('❌ [AdminResourceManagement] Save error:', err);
      alert(err.message);
    }
  };

  const handleSaveVehicle = async (vehicle: Omit<Vehicle, 'id'>) => {
    await handleSave(vehicle);
  };

  // ============================================
  // Filtering & Pagination
  // ============================================
  const getFilteredData = () => {
    const query = searchQuery.toLowerCase();
    
    switch (activeTab) {
      case 'company-drivers':
        return companyDrivers.filter(d => 
          d.name?.toLowerCase().includes(query) ||
          d.employeeId?.toLowerCase().includes(query) ||
          d.nationalId?.includes(query) ||
          d.mobile?.includes(query) ||
          d.accountNumber?.includes(query)
        );
      case 'company-vehicles':
        return companyVehicles.filter(v => 
          v.model?.toLowerCase().includes(query) ||
          v.brand?.toLowerCase().includes(query) ||
          v.vin?.toLowerCase().includes(query) ||
          v.vehicleCode?.toLowerCase().includes(query) ||
          `${v.plateNumber?.part1}${v.plateNumber?.letter}${v.plateNumber?.part2}`.includes(query)
        );
      case 'personal-drivers':
        return personalDrivers.filter(d => 
          d.name?.toLowerCase().includes(query) ||
          d.nationalId?.includes(query) ||
          d.mobile?.includes(query) ||
          d.driverSmartId?.includes(query)
        );
      case 'personal-vehicles':
        return personalVehicles.filter(v => 
          v.truckSmartId?.toLowerCase().includes(query) ||
          v.vehicleType?.toLowerCase().includes(query) ||
          `${v.platePart1}${v.plateLetter}${v.platePart2}`.includes(query)
        );
      default:
        return [];
    }
  };

  const filteredData = useMemo(() => getFilteredData(), [
    activeTab, searchQuery, companyDrivers, companyVehicles, personalDrivers, personalVehicles
  ]);

  const totalPages = Math.ceil(filteredData.length / itemsPerPage);
  const paginatedData = filteredData.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  // ============================================
  // Render Helpers
  // ============================================
  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '-';
    try {
      return new Date(dateStr).toLocaleDateString('fa-IR');
    } catch {
      return dateStr;
    }
  };

  const formatPlate = (plate: any) => {
    if (!plate) return '-';
    return `${plate.part1 || ''} ${plate.letter || ''} ${plate.part2 || ''} - ${plate.cityCode || ''}`;
  };

  const tabs = [
    { key: 'driver-payroll' as TabType, label: 'حقوق رانندگان (اکسل)', count: 0 },
    { key: 'bol-cost-excel' as TabType, label: 'هزینه بارنامه (اکسل)', count: 0 },
    { key: 'hr-excel' as TabType, label: 'منابع انسانی (اکسل)', count: 0 },
    { key: 'company-drivers' as TabType, label: 'رانندگان شرکتی', count: companyDrivers.length },
    { key: 'company-vehicles' as TabType, label: 'خودروهای شرکتی', count: companyVehicles.length },
    { key: 'personal-drivers' as TabType, label: 'رانندگان شخصی', count: personalDrivers.length },
    { key: 'personal-vehicles' as TabType, label: 'خودروهای شخصی', count: personalVehicles.length },
  ];

  // ============================================
  // Table Renderers
  // ============================================
  const renderCompanyDriversTable = () => (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200 text-sm">
        <thead className="bg-gray-50">
          <tr>
            <th className="px-3 py-2 text-right font-medium text-gray-500">ردیف</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">کد پرسنلی</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نام</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نام پدر</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">کد ملی</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">موبایل</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">شماره گواهینامه</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نوع گواهینامه</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">تاریخ انقضا</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">تاریخ استخدام</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">عنوان شغلی</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">شماره حساب</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">عملیات</th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {(paginatedData as CompanyDriver[]).map((driver, idx) => (
            <tr key={driver.id} className="hover:bg-gray-50">
              <td className="px-3 py-2">{(currentPage - 1) * itemsPerPage + idx + 1}</td>
              <td className="px-3 py-2 font-mono">{driver.employeeId || '-'}</td>
              <td className="px-3 py-2 font-medium">{driver.name || '-'}</td>
              <td className="px-3 py-2">{driver.fatherName || '-'}</td>
              <td className="px-3 py-2 font-mono">{driver.nationalId || '-'}</td>
              <td className="px-3 py-2 font-mono" dir="ltr">{driver.mobile || '-'}</td>
              <td className="px-3 py-2">{driver.licenseNumber || '-'}</td>
              <td className="px-3 py-2">{driver.licenseType || '-'}</td>
              <td className="px-3 py-2">{formatDate(driver.licenseExpiryDate)}</td>
              <td className="px-3 py-2">{formatDate(driver.hireDate)}</td>
              <td className="px-3 py-2">{driver.jobTitle || '-'}</td>
              <td className="px-3 py-2 font-mono" dir="ltr">{driver.accountNumber || '-'}</td>
              <td className="px-3 py-2">
                <div className="flex gap-1">
                  <button
                    onClick={() => { 
                      // ایجاد یک کپی عمیق از driver برای جلوگیری از تغییر reference
                      const driverCopy = JSON.parse(JSON.stringify(driver));
                      setSelectedItem(driverCopy);
                      setModalMode('edit');
                      setShowModal(true);
                    }}
                    className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200"
                  >
                    ویرایش
                  </button>
                  <button
                    onClick={() => handleDelete('company-drivers', driver.id)}
                    className="px-2 py-1 text-xs bg-red-100 text-red-700 rounded hover:bg-red-200"
                  >
                    حذف
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderCompanyVehiclesTable = () => (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200 text-sm">
        <thead className="bg-gray-50">
          <tr>
            <th className="px-3 py-2 text-right font-medium text-gray-500">ردیف</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">کد خودرو</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">پلاک</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نوع وسیله نقلیه</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نوع خودرو</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">برند</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">مدل</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">رنگ</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">سال ساخت</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">VIN</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">شماره شاسی</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">شماره موتور</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">شعبه</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">وضعیت</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">عملیات</th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {(paginatedData as CompanyVehicle[]).map((vehicle, idx) => (
            <tr key={vehicle.id} className="hover:bg-gray-50">
              <td className="px-3 py-2">{(currentPage - 1) * itemsPerPage + idx + 1}</td>
              <td className="px-3 py-2 font-mono">{vehicle.vehicleCode || '-'}</td>
              <td className="px-3 py-2 font-mono" dir="ltr">{formatPlate(vehicle.plateNumber)}</td>
              <td className="px-3 py-2">
                <span className="px-2 py-1 bg-blue-100 text-blue-700 rounded text-xs">
                  {vehicle.vehicleCategory || vehicle.type || '-'}
                </span>
              </td>
              <td className="px-3 py-2">
                <span className="px-2 py-1 bg-green-100 text-green-700 rounded text-xs">
                  {vehicle.vehicleType || '-'}
                </span>
              </td>
              <td className="px-3 py-2">{vehicle.brand || '-'}</td>
              <td className="px-3 py-2">{vehicle.model || '-'}</td>
              <td className="px-3 py-2">{vehicle.color || '-'}</td>
              <td className="px-3 py-2">{vehicle.year || '-'}</td>
              <td className="px-3 py-2 font-mono text-xs">{vehicle.vin || '-'}</td>
              <td className="px-3 py-2 font-mono text-xs">{vehicle.chassisNumber || '-'}</td>
              <td className="px-3 py-2 font-mono text-xs">{vehicle.engineNumber || '-'}</td>
              <td className="px-3 py-2">{vehicle.branchName || '-'}</td>
              <td className="px-3 py-2">
                <span className={`px-2 py-1 rounded text-xs ${
                  vehicle.status === 'Active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-700'
                }`}>
                  {vehicle.status || '-'}
                </span>
              </td>
              <td className="px-3 py-2">
                <button
                  onClick={() => { 
                    // ایجاد یک کپی عمیق از vehicle برای جلوگیری از تغییر reference
                    const vehicleCopy = JSON.parse(JSON.stringify(vehicle));
                    setSelectedItem(vehicleCopy);
                    setModalMode('edit');
                    setShowModal(true);
                  }}
                  className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200"
                >
                  ویرایش
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderPersonalDriversTable = () => (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200 text-sm">
        <thead className="bg-gray-50">
          <tr>
            <th className="px-3 py-2 text-right font-medium text-gray-500">ردیف</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">کد ملی</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نام</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">موبایل</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">هوشمند راننده</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">تاریخ ثبت</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">عملیات</th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {(paginatedData as PersonalDriver[]).map((driver, idx) => (
            <tr key={driver.id} className="hover:bg-gray-50">
              <td className="px-3 py-2">{(currentPage - 1) * itemsPerPage + idx + 1}</td>
              <td className="px-3 py-2 font-mono">{driver.nationalId || '-'}</td>
              <td className="px-3 py-2 font-medium">{driver.name || '-'}</td>
              <td className="px-3 py-2 font-mono" dir="ltr">{driver.mobile || '-'}</td>
              <td className="px-3 py-2 font-mono">{driver.driverSmartId || '-'}</td>
              <td className="px-3 py-2">{formatDate(driver.createdAt)}</td>
              <td className="px-3 py-2">
                <div className="flex gap-1">
                  <button
                    onClick={() => { 
                      // ایجاد یک کپی عمیق از driver برای جلوگیری از تغییر reference
                      const driverCopy = JSON.parse(JSON.stringify(driver));
                      setSelectedItem(driverCopy);
                      setModalMode('edit');
                      setShowModal(true);
                    }}
                    className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200"
                  >
                    ویرایش
                  </button>
                  <button
                    onClick={() => handleDelete('personal-drivers', driver.id)}
                    className="px-2 py-1 text-xs bg-red-100 text-red-700 rounded hover:bg-red-200"
                  >
                    حذف
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderPersonalVehiclesTable = () => (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200 text-sm">
        <thead className="bg-gray-50">
          <tr>
            <th className="px-3 py-2 text-right font-medium text-gray-500">ردیف</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">هوشمند کامیون</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">پلاک</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نوع خودرو</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">نوع استفاده</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">تاریخ ثبت</th>
            <th className="px-3 py-2 text-right font-medium text-gray-500">عملیات</th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {(paginatedData as PersonalVehicle[]).map((vehicle, idx) => (
            <tr key={vehicle.id} className="hover:bg-gray-50">
              <td className="px-3 py-2">{(currentPage - 1) * itemsPerPage + idx + 1}</td>
              <td className="px-3 py-2 font-mono">{vehicle.truckSmartId || '-'}</td>
              <td className="px-3 py-2 font-mono" dir="ltr">
                {vehicle.formattedPlate || `${vehicle.platePart1} ${vehicle.plateLetter} ${vehicle.platePart2} - ${vehicle.plateCityCode}`}
              </td>
              <td className="px-3 py-2">{vehicle.vehicleType || '-'}</td>
              <td className="px-3 py-2">{vehicle.vehicleUsage || '-'}</td>
              <td className="px-3 py-2">{formatDate(vehicle.createdAt)}</td>
              <td className="px-3 py-2">
                <div className="flex gap-1">
                  <button
                    onClick={() => { 
                      // ایجاد یک کپی عمیق از vehicle برای جلوگیری از تغییر reference
                      const vehicleCopy = JSON.parse(JSON.stringify(vehicle));
                      setSelectedItem(vehicleCopy);
                      setModalMode('edit');
                      setShowModal(true);
                    }}
                    className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200"
                  >
                    ویرایش
                  </button>
                  <button
                    onClick={() => handleDelete('personal-vehicles', vehicle.id)}
                    className="px-2 py-1 text-xs bg-red-100 text-red-700 rounded hover:bg-red-200"
                  >
                    حذف
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderTable = () => {
    switch (activeTab) {
      case 'company-drivers':
        return renderCompanyDriversTable();
      case 'company-vehicles':
        return renderCompanyVehiclesTable();
      case 'personal-drivers':
        return renderPersonalDriversTable();
      case 'personal-vehicles':
        return renderPersonalVehiclesTable();
      default:
        return null;
    }
  };

  // ============================================
  // Modal Forms
  // ============================================
  const renderModal = () => {
    if (!showModal) return null;

    return (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <div className="bg-white rounded-lg p-6 w-full max-w-4xl max-h-[90vh] overflow-auto">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-xl font-bold">
              {modalMode === 'add' ? 'افزودن' : 'ویرایش'} {
                activeTab === 'company-drivers' ? 'راننده شرکتی' :
                activeTab === 'company-vehicles' ? 'خودرو شرکتی' :
                activeTab === 'personal-drivers' ? 'راننده شخصی' :
                'خودرو شخصی'
              }
            </h2>
            <button
              onClick={() => { 
                setShowModal(false);
                setSelectedItem(null);
                setModalMode('add');
              }}
              className="text-gray-500 hover:text-gray-700 text-2xl"
            >
              ✕
            </button>
          </div>

          {activeTab === 'company-drivers' && (
            <CompanyDriverForm
              key={`${modalMode}-${selectedItem?.id || 'new'}`} // اضافه کردن modalMode به key برای force re-render
              initialData={modalMode === 'edit' ? selectedItem : null}
              onSave={handleSave}
              onCancel={() => { setShowModal(false); setSelectedItem(null); setModalMode('add'); }}
            />
          )}
          {activeTab === 'company-vehicles' && (
            <VehicleFormDialog
              isOpen={showModal}
              onClose={() => { setShowModal(false); setSelectedItem(null); }}
              onSave={handleSaveVehicle}
              initialData={modalMode === 'edit' ? (selectedItem as Vehicle) : null}
              branches={branches}
              showSpecsButton={true}
            />
          )}
          {activeTab === 'personal-drivers' && (
            <PersonalDriverForm
              initialData={modalMode === 'edit' ? selectedItem : null}
              onSave={handleSave}
              onCancel={() => { setShowModal(false); setSelectedItem(null); }}
            />
          )}
          {activeTab === 'personal-vehicles' && (
            <PersonalVehicleForm
              initialData={modalMode === 'edit' ? selectedItem : null}
              onSave={handleSave}
              onCancel={() => { setShowModal(false); setSelectedItem(null); }}
            />
          )}
        </div>
      </div>
    );
  };

  // ============================================
  // Main Render
  // ============================================
  return (
    <div className="p-6 bg-gray-50 min-h-screen" dir="rtl">
      <div className="bg-white rounded-lg shadow-sm">
        {/* Header */}
        <div className="p-4 border-b">
          <h1 className="text-2xl font-bold text-gray-800 mb-4">مدیریت منابع (ادمین)</h1>
          
          {/* Tabs */}
          <div className="flex flex-wrap gap-2 mb-4">
            {tabs.map(tab => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`px-4 py-2 rounded-lg font-medium transition ${
                  activeTab === tab.key
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                {tab.label}
                <span className="mr-2 px-2 py-0.5 bg-white/20 rounded text-sm">
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {activeTab === 'driver-payroll' ? (
            <div className="text-sm text-gray-600 bg-blue-50 border border-blue-200 rounded-lg p-3">
              فایل ماهانه حقوق با ستون‌های شماره پرسنل، جمع حقوق و مزایا، بیمه تامین اجتماعی (۷٪ کارگر) و … را برای{' '}
              <strong>پرداختی کدام دوره</strong> آپلود کنید. در تب عملکرد ترابری سنگین به‌صورت «ناخالص پرداختی شرکت»
              نمایش داده می‌شود.
            </div>
          ) : activeTab === 'bol-cost-excel' ? (
            <div className="text-sm text-gray-600 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
              خروجی هزینه بارنامه با ستون‌های شماره بارنامه، تاریخ، کرایه پایه و <strong>جمع هزینه‌ها (ریال)</strong>.
              هر آپلود به دادهٔ قبلی <strong>اضافه</strong> می‌شود. در عملکرد سنگین: تجمیع تاریخی برای ناوگان و تطبیق شماره
              بارنامه برای پروفایل راننده.
            </div>
          ) : activeTab === 'hr-excel' ? (
            <div className="text-sm text-gray-600 bg-amber-50 border border-amber-200 rounded-lg p-3">
              فایل خروجی Power Query با شیت <strong>HR</strong> را اینجا بارگذاری کنید. جدول پرسنل در پایگاه داده
              جایگزین می‌شود؛ داشبورد ترابری → تب منابع انسانی به‌روز می‌شود.
            </div>
          ) : (
          <div className="flex flex-wrap gap-4 items-center">
            <div className="flex-1 min-w-[200px]">
              <input
                type="text"
                placeholder="جستجو..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
            <button
              onClick={() => { setModalMode('add'); setSelectedItem(null); setShowModal(true); }}
              className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 font-medium"
            >
              + افزودن جدید
            </button>
            <ImportExcelButton 
              type={activeTab} 
              onImportSuccess={fetchData}
            />
            <button
              onClick={fetchData}
              disabled={loading}
              className="px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 disabled:opacity-50"
            >
              {loading ? 'در حال بارگذاری...' : '🔄 بازخوانی'}
            </button>
          </div>
          )}
          {activeTab === 'hr-excel' && (
            <div className="mt-4">
              <ImportExcelButton type="hr-excel" onImportSuccess={async () => undefined} />
            </div>
          )}
        </div>

        {/* Error */}
        {error && (
          <div className="p-4 bg-red-50 text-red-700 border-b border-red-200">
            {error}
          </div>
        )}

        {/* Content */}
        <div className="p-4">
          {activeTab === 'driver-payroll' ? (
            <DriverPayrollImportTab />
          ) : activeTab === 'bol-cost-excel' ? (
            <BolCostImportTab />
          ) : activeTab === 'hr-excel' ? (
            <p className="text-center text-gray-500 py-8">پس از Import، آمار را در داشبورد ترابری → منابع انسانی ببینید.</p>
          ) : loading ? (
            <div className="text-center py-10 text-gray-500">در حال بارگذاری...</div>
          ) : filteredData.length === 0 ? (
            <div className="text-center py-10 text-gray-500">هیچ رکوردی یافت نشد</div>
          ) : (
            <>
              {renderTable()}
              
              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex justify-center items-center gap-2 mt-4 pt-4 border-t">
                  <button
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="px-3 py-1 bg-gray-100 rounded disabled:opacity-50"
                  >
                    قبلی
                  </button>
                  <span className="px-4 py-1 text-sm text-gray-600">
                    صفحه {currentPage} از {totalPages} (کل: {filteredData.length})
                  </span>
                  <button
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="px-3 py-1 bg-gray-100 rounded disabled:opacity-50"
                  >
                    بعدی
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {renderModal()}
    </div>
  );
};

// ============================================
// Form Components
// ============================================

// Company Driver Form
const CompanyDriverForm: React.FC<{
  initialData: CompanyDriver | null;
  onSave: (data: any) => void;
  onCancel: () => void;
}> = ({ initialData, onSave, onCancel }) => {
  // تابع کمکی برای تبدیل تاریخ به فرمت مناسب
  const formatDateForInput = (dateStr: string | undefined | null): string => {
    if (!dateStr) return '';
    // اگر تاریخ به صورت ISO string است (مثلاً "2024-01-01T00:00:00.000Z")
    if (dateStr.includes('T')) {
      return dateStr.split('T')[0];
    }
    // اگر تاریخ به صورت string ساده است (مثلاً "2024-01-01")
    if (dateStr.includes('-')) {
      return dateStr.split(' ')[0]; // فقط قسمت تاریخ را بگیر
    }
    return '';
  };

  const [form, setForm] = useState({
    employeeId: initialData?.employeeId || '',
    name: initialData?.name || '',
    fatherName: initialData?.fatherName || '',
    nationalId: initialData?.nationalId || '',
    birthDate: formatDateForInput(initialData?.birthDate),
    idNumber: initialData?.idNumber || '',
    birthPlace: initialData?.birthPlace || '',
    issuePlace: initialData?.issuePlace || '',
    homePhone: initialData?.homePhone || '',
    workPhone: initialData?.workPhone || '',
    mobile: initialData?.mobile || '',
    postalCode: initialData?.postalCode || '',
    homeAddress: initialData?.homeAddress || '',
    workLocation: initialData?.workLocation || '',
    jobTitle: initialData?.jobTitle || '',
    hireDate: formatDateForInput(initialData?.hireDate),
    terminationDate: formatDateForInput(initialData?.terminationDate),
    licenseNumber: initialData?.licenseNumber || '',
    licenseType: initialData?.licenseType || '',
    licenseIssueDate: formatDateForInput(initialData?.licenseIssueDate),
    licenseIssuePlace: initialData?.licenseIssuePlace || '',
    licenseExpiryDate: formatDateForInput(initialData?.licenseExpiryDate),
    accountNumber: initialData?.accountNumber || '',
  });

  // به‌روزرسانی form وقتی initialData تغییر می‌کند
  useEffect(() => {
    console.log('📝 [CompanyDriverForm] initialData changed:', {
      hasInitialData: !!initialData,
      initialDataId: initialData?.id || null,
      initialDataName: initialData?.name || null
    });
    
    if (initialData) {
      // تبدیل تاریخ‌های ذخیره‌شده به فرمت YYYY-MM-DD برای JalaliDateInput
      const formatDateForInput = (dateStr: string | undefined | null): string => {
        if (!dateStr) return '';
        // اگر تاریخ به صورت ISO string است (مثلاً "2024-01-01T00:00:00.000Z")
        if (dateStr.includes('T')) {
          return dateStr.split('T')[0];
        }
        // اگر تاریخ به صورت string ساده است (مثلاً "2024-01-01")
        if (dateStr.includes('-')) {
          return dateStr.split(' ')[0]; // فقط قسمت تاریخ را بگیر
        }
        return '';
      };
      
      const newForm = {
        employeeId: initialData.employeeId || '',
        name: initialData.name || '',
        fatherName: initialData.fatherName || '',
        nationalId: initialData.nationalId || '',
        birthDate: formatDateForInput(initialData.birthDate),
        idNumber: initialData.idNumber || '',
        birthPlace: initialData.birthPlace || '',
        issuePlace: initialData.issuePlace || '',
        homePhone: initialData.homePhone || '',
        workPhone: initialData.workPhone || '',
        mobile: initialData.mobile || '',
        postalCode: initialData.postalCode || '',
        homeAddress: initialData.homeAddress || '',
        workLocation: initialData.workLocation || '',
        jobTitle: initialData.jobTitle || '',
        hireDate: formatDateForInput(initialData.hireDate),
        terminationDate: formatDateForInput(initialData.terminationDate),
        licenseNumber: initialData.licenseNumber || '',
        licenseType: initialData.licenseType || '',
        licenseIssueDate: formatDateForInput(initialData.licenseIssueDate),
        licenseIssuePlace: initialData.licenseIssuePlace || '',
        licenseExpiryDate: formatDateForInput(initialData.licenseExpiryDate),
        accountNumber: initialData.accountNumber || '',
      };
      
      console.log('📝 [CompanyDriverForm] Setting form with data:', {
        name: newForm.name,
        employeeId: newForm.employeeId,
        nationalId: newForm.nationalId
      });
      
      setForm(newForm);
    } else {
      // اگر initialData null است، فرم را reset کن
      console.log('📝 [CompanyDriverForm] Resetting form (no initialData)');
      setForm({
        employeeId: '',
        name: '',
        fatherName: '',
        nationalId: '',
        birthDate: '',
        idNumber: '',
        birthPlace: '',
        issuePlace: '',
        homePhone: '',
        workPhone: '',
        mobile: '',
        postalCode: '',
        homeAddress: '',
        workLocation: '',
        jobTitle: '',
        hireDate: '',
        terminationDate: '',
        licenseNumber: '',
        licenseType: '',
        licenseIssueDate: '',
        licenseIssuePlace: '',
        licenseExpiryDate: '',
        accountNumber: '',
      });
    }
  }, [initialData]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.employeeId || !form.name) {
      alert('کد پرسنلی و نام الزامی است');
      return;
    }
    if (!form.nationalId || !form.nationalId.trim()) {
      alert('کد ملی الزامی است');
      return;
    }
    const normalizedForm = {
      ...form,
      nationalId: form.nationalId.trim(),
    };
    onSave(normalizedForm);
  };

  const inputClass = "w-full px-3 py-2 border rounded focus:ring-2 focus:ring-blue-500 text-sm";
  const labelClass = "block text-sm font-medium text-gray-700 mb-1";

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div>
        <label className={labelClass}>کد پرسنلی *</label>
        <input type="text" value={form.employeeId} onChange={e => setForm({...form, employeeId: e.target.value})} className={inputClass} required />
      </div>
      <div>
        <label className={labelClass}>نام *</label>
        <input type="text" value={form.name} onChange={e => setForm({...form, name: e.target.value})} className={inputClass} required />
      </div>
      <div>
        <label className={labelClass}>نام پدر</label>
        <input type="text" value={form.fatherName} onChange={e => setForm({...form, fatherName: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>کد ملی *</label>
        <input type="text" value={form.nationalId} onChange={e => setForm({...form, nationalId: e.target.value})} className={inputClass} required />
      </div>
      <div>
        <label className={labelClass}>تاریخ تولد (شمسی)</label>
        <JalaliDateInput
          value={form.birthDate}
          onChange={(value) => setForm({ ...form, birthDate: value })}
          placeholder="مثال: 1365/03/21"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>شماره شناسنامه</label>
        <input type="text" value={form.idNumber} onChange={e => setForm({...form, idNumber: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>محل تولد</label>
        <input type="text" value={form.birthPlace} onChange={e => setForm({...form, birthPlace: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>محل صدور</label>
        <input type="text" value={form.issuePlace} onChange={e => setForm({...form, issuePlace: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>تلفن منزل</label>
        <input type="text" value={form.homePhone} onChange={e => setForm({...form, homePhone: e.target.value})} className={inputClass} dir="ltr" />
      </div>
      <div>
        <label className={labelClass}>تلفن کار</label>
        <input type="text" value={form.workPhone} onChange={e => setForm({...form, workPhone: e.target.value})} className={inputClass} dir="ltr" />
      </div>
      <div>
        <label className={labelClass}>موبایل</label>
        <input type="text" value={form.mobile} onChange={e => setForm({...form, mobile: e.target.value})} className={inputClass} dir="ltr" />
      </div>
      <div>
        <label className={labelClass}>کد پستی</label>
        <input type="text" value={form.postalCode} onChange={e => setForm({...form, postalCode: e.target.value})} className={inputClass} />
      </div>
      <div className="md:col-span-2">
        <label className={labelClass}>آدرس منزل</label>
        <input type="text" value={form.homeAddress} onChange={e => setForm({...form, homeAddress: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>محل کار</label>
        <select value={form.workLocation} onChange={e => setForm({...form, workLocation: e.target.value})} className={inputClass}>
          <option value="">انتخاب کنید</option>
          <option value="تهران">تهران</option>
          <option value="کرج">کرج</option>
          <option value="اصفهان">اصفهان</option>
          <option value="شیراز">شیراز</option>
          <option value="مشهد">مشهد</option>
          <option value="تبریز">تبریز</option>
          <option value="اهواز">اهواز</option>
          <option value="قم">قم</option>
          <option value="رشت">رشت</option>
          <option value="کرمان">کرمان</option>
          <option value="ارومیه">ارومیه</option>
          <option value="سایر">سایر</option>
        </select>
      </div>
      <div>
        <label className={labelClass}>عنوان شغلی</label>
        <select value={form.jobTitle} onChange={e => setForm({...form, jobTitle: e.target.value})} className={inputClass}>
          <option value="">انتخاب کنید</option>
          <option value="راننده پایه یکم">راننده پایه یکم</option>
          <option value="راننده پایه دوم">راننده پایه دوم</option>
          <option value="راننده پایه سوم">راننده پایه سوم</option>
          <option value="راننده کمکی">راننده کمکی</option>
          <option value="راننده سرویس">راننده سرویس</option>
          <option value="راننده توزیع">راننده توزیع</option>
          <option value="راننده مدیریت">راننده مدیریت</option>
          <option value="سرپرست رانندگان">سرپرست رانندگان</option>
          <option value="سایر">سایر</option>
        </select>
      </div>
      <div>
        <label className={labelClass}>تاریخ استخدام (شمسی)</label>
        <JalaliDateInput
          value={form.hireDate}
          onChange={(value) => setForm({ ...form, hireDate: value })}
          placeholder="مثال: 1400/05/01"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>تاریخ پایان کار (شمسی)</label>
        <JalaliDateInput
          value={form.terminationDate}
          onChange={(value) => setForm({ ...form, terminationDate: value })}
          placeholder="مثال: 1404/12/29"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>شماره گواهینامه</label>
        <input type="text" value={form.licenseNumber} onChange={e => setForm({...form, licenseNumber: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>نوع گواهینامه</label>
        <select value={form.licenseType} onChange={e => setForm({...form, licenseType: e.target.value})} className={inputClass}>
          <option value="">انتخاب کنید</option>
          <option value="پایه یکم">پایه یکم</option>
          <option value="پایه دوم">پایه دوم</option>
          <option value="پایه سوم">پایه سوم</option>
        </select>
      </div>
      <div>
        <label className={labelClass}>تاریخ صدور گواهینامه (شمسی)</label>
        <JalaliDateInput
          value={form.licenseIssueDate}
          onChange={(value) => setForm({ ...form, licenseIssueDate: value })}
          placeholder="مثال: 1398/06/10"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>محل صدور گواهینامه</label>
        <input type="text" value={form.licenseIssuePlace} onChange={e => setForm({...form, licenseIssuePlace: e.target.value})} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>تاریخ انقضا گواهینامه (شمسی)</label>
        <JalaliDateInput
          value={form.licenseExpiryDate}
          onChange={(value) => setForm({ ...form, licenseExpiryDate: value })}
          placeholder="مثال: 1408/06/10"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>شماره حساب</label>
        <input type="text" value={form.accountNumber} onChange={e => setForm({...form, accountNumber: e.target.value})} className={inputClass} dir="ltr" />
      </div>

      <div className="md:col-span-3 flex justify-end gap-3 pt-4 border-t mt-4">
        <button type="button" onClick={onCancel} className="px-4 py-2 bg-gray-200 text-gray-700 rounded hover:bg-gray-300">
          انصراف
        </button>
        <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700">
          ذخیره
        </button>
      </div>
    </form>
  );
};

// Company Vehicle Form - REMOVED: Now using VehicleFormDialog
// This component has been replaced by VehicleFormDialog for consistency

// Personal Driver Form
const PersonalDriverForm: React.FC<{
  initialData: PersonalDriver | null;
  onSave: (data: any) => void;
  onCancel: () => void;
}> = ({ initialData, onSave, onCancel }) => {
  const [form, setForm] = useState({
    nationalId: initialData?.nationalId || '',
    name: initialData?.name || '',
    mobile: initialData?.mobile || '',
    driverSmartId: initialData?.driverSmartId || '',
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.nationalId || !form.name || !form.mobile || !form.driverSmartId) {
      alert('همه فیلدها الزامی است');
      return;
    }
    onSave(form);
  };

  const inputClass = "w-full px-3 py-2 border rounded focus:ring-2 focus:ring-blue-500 text-sm";
  const labelClass = "block text-sm font-medium text-gray-700 mb-1";

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <label className={labelClass}>کد ملی *</label>
        <input 
          type="text" 
          value={form.nationalId} 
          onChange={e => setForm({...form, nationalId: e.target.value})} 
          className={inputClass} 
          required 
        />
      </div>
      <div>
        <label className={labelClass}>نام *</label>
        <input type="text" value={form.name} onChange={e => setForm({...form, name: e.target.value})} className={inputClass} required />
      </div>
      <div>
        <label className={labelClass}>موبایل *</label>
        <input type="text" value={form.mobile} onChange={e => setForm({...form, mobile: e.target.value})} className={inputClass} required dir="ltr" />
      </div>
      <div>
        <label className={labelClass}>هوشمند راننده *</label>
        <input type="text" value={form.driverSmartId} onChange={e => setForm({...form, driverSmartId: e.target.value})} className={inputClass} required />
      </div>

      <div className="md:col-span-2 flex justify-end gap-3 pt-4 border-t mt-4">
        <button type="button" onClick={onCancel} className="px-4 py-2 bg-gray-200 text-gray-700 rounded hover:bg-gray-300">
          انصراف
        </button>
        <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700">
          ذخیره
        </button>
      </div>
    </form>
  );
};

// Personal Vehicle Form
const PersonalVehicleForm: React.FC<{
  initialData: PersonalVehicle | null;
  onSave: (data: any) => void;
  onCancel: () => void;
}> = ({ initialData, onSave, onCancel }) => {
  const [form, setForm] = useState({
    truckSmartId: initialData?.truckSmartId || '',
    platePart1: initialData?.platePart1 || '',
    plateLetter: initialData?.plateLetter || DEFAULT_PLATE_LETTER,
    platePart2: initialData?.platePart2 || '',
    plateCityCode: initialData?.plateCityCode || '',
    vehicleType: initialData?.vehicleType || '',
    vehicleUsage: initialData?.vehicleUsage || '',
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.truckSmartId || !form.platePart1 || !form.plateLetter || !form.platePart2 || !form.plateCityCode || !form.vehicleType) {
      alert('هوشمند کامیون، پلاک و نوع خودرو الزامی است');
      return;
    }
    onSave(form);
  };

  const inputClass = "w-full px-3 py-2 border rounded focus:ring-2 focus:ring-blue-500 text-sm";
  const labelClass = "block text-sm font-medium text-gray-700 mb-1";

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <label className={labelClass}>هوشمند کامیون *</label>
        <input type="text" value={form.truckSmartId} onChange={e => setForm({...form, truckSmartId: e.target.value})} className={inputClass} required />
      </div>
      <div>
        <label className={labelClass}>پلاک *</label>
        <IranianPlateInput
          inputClassName={inputClass}
          value={{
            part1: form.platePart1,
            letter: form.plateLetter || DEFAULT_PLATE_LETTER,
            part2: form.platePart2,
            cityCode: form.plateCityCode,
          }}
          onChange={(p) =>
            setForm({
              ...form,
              platePart1: p.part1,
              plateLetter: p.letter,
              platePart2: p.part2,
              plateCityCode: p.cityCode,
            })
          }
        />
      </div>
      <div>
        <label className={labelClass}>نوع خودرو *</label>
        <select value={form.vehicleType} onChange={e => setForm({...form, vehicleType: e.target.value})} className={inputClass} required>
          <option value="">انتخاب کنید</option>
          {vehicleTypes.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          <option value="کامیون">کامیون</option>
          <option value="کامیونت">کامیونت</option>
          <option value="تریلی">تریلی</option>
          <option value="کشنده">کشنده</option>
          <option value="خاور">خاور</option>
          <option value="یخچالدار">یخچالدار</option>
          <option value="تانکر">تانکر</option>
          <option value="کفی">کفی</option>
          <option value="چادری">چادری</option>
          <option value="بونکر">بونکر</option>
          <option value="سایر">سایر</option>
        </select>
      </div>
      <div>
        <label className={labelClass}>نوع استفاده</label>
        <select value={form.vehicleUsage} onChange={e => setForm({...form, vehicleUsage: e.target.value})} className={inputClass}>
          <option value="">انتخاب کنید</option>
          <option value="حمل بار">حمل بار</option>
          <option value="حمل یخچالی">حمل یخچالی</option>
          <option value="حمل مایعات">حمل مایعات</option>
          <option value="حمل فله">حمل فله</option>
          <option value="حمل کانتینر">حمل کانتینر</option>
          <option value="توزیع شهری">توزیع شهری</option>
          <option value="توزیع بین شهری">توزیع بین شهری</option>
          <option value="سایر">سایر</option>
        </select>
      </div>

      <div className="md:col-span-2 flex justify-end gap-3 pt-4 border-t mt-4">
        <button type="button" onClick={onCancel} className="px-4 py-2 bg-gray-200 text-gray-700 rounded hover:bg-gray-300">
          انصراف
        </button>
        <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700">
          ذخیره
        </button>
      </div>
    </form>
  );
};

// ============================================
// Bill-of-lading costs Excel (full replace)
// ============================================
const BolCostImportTab: React.FC = () => {
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [meta, setMeta] = useState<{
    imports: { source_filename: string; row_count: number; uploaded_at: string }[];
    rowCount: number;
    storedDateFrom?: string | null;
    storedDateTo?: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setError(null);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(getApiUrl('bol-costs/imports'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('خطا در خواندن وضعیت');
      setMeta(await res.json());
    } catch (e: any) {
      setError(e.message || 'خطا');
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const handleUpload = async () => {
    if (!file) {
      alert('فایل اکسل را انتخاب کنید.');
      return;
    }
    setUploading(true);
    try {
      const token = localStorage.getItem('token');
      const formData = new FormData();
      formData.append('file', file);
      formData.append('originalFileName', file.name);
      const res = await fetch(getApiUrl('bol-costs/import-excel'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'خطا در آپلود');
      const rangeLine =
        data.storedDateFrom && data.storedDateTo
          ? `\nبازهٔ ذخیره‌شده: از ${data.storedDateFrom} تا ${data.storedDateTo}`
          : '';
      alert(
        `✅ ${data.message}\nردیف این فایل: ${data.rowCount}\nکل ردیف‌ها: ${data.totalRowCount ?? ''}${rangeLine}`
      );
      setFile(null);
      await refresh();
    } catch (e: any) {
      alert(`❌ ${e.message}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-4">
      {error && <div className="text-red-700 bg-red-50 border border-red-200 rounded p-3">{error}</div>}
      <div className="border rounded-lg p-4 bg-gray-50 space-y-4">
        <p className="text-xs text-gray-600">
          فایل می‌تواند چند ماه را داشته باشد؛ در گزارش دوره، ردیف‌ها با <strong>تاریخ</strong> داخل بازهٔ همان دوره مالی
          جمع می‌شوند. هر بار آپلود، ردیف‌های جدید به انتهای دادهٔ قبلی اضافه می‌شوند.
        </p>
        {meta && meta.rowCount > 0 && meta.storedDateFrom && meta.storedDateTo ? (
          <div className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            در پایگاه از تاریخ <strong>{meta.storedDateFrom}</strong> تا <strong>{meta.storedDateTo}</strong> قبلاً
            آپلود شده است ({meta.rowCount.toLocaleString('fa-IR')} ردیف).
          </div>
        ) : (
          <div className="text-sm text-gray-500">هنوز ردیفی در پایگاه ثبت نشده است.</div>
        )}
        <input type="file" accept=".xlsx,.xls" onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={uploading} />
        {file && <p className="text-sm text-gray-600">{file.name}</p>}
        <button
          type="button"
          onClick={handleUpload}
          disabled={uploading || !file}
          className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50"
        >
          {uploading ? 'در حال ذخیره…' : 'افزودن به جدول هزینه بارنامه'}
        </button>
      </div>
      {meta && meta.imports[0] && (
        <p className="text-sm text-gray-600">
          آخرین فایل: {meta.imports[0].source_filename} —{' '}
          {new Date(meta.imports[0].uploaded_at).toLocaleString('fa-IR')}
        </p>
      )}
    </div>
  );
};

// ============================================
// Driver payroll Excel (per financial period)
// ============================================
type FinancialPeriodOpt = { id: string; periodName: string; status: string };

const DriverPayrollImportTab: React.FC = () => {
  const [periods, setPeriods] = useState<FinancialPeriodOpt[]>([]);
  const [periodId, setPeriodId] = useState('');
  const [imports, setImports] = useState<
    {
      id: number;
      financial_period_id: string;
      period_name: string;
      source_filename: string;
      row_count: number;
      uploaded_at: string;
    }[]
  >([]);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const token = localStorage.getItem('token');
      const headers = { Authorization: `Bearer ${token}` };
      const [pRes, iRes] = await Promise.all([
        fetch(getApiUrl('financial/periods'), { headers }),
        fetch(getApiUrl('driver-payroll/imports'), { headers }),
      ]);
      if (!pRes.ok) throw new Error('خطا در خواندن دوره‌های مالی');
      if (!iRes.ok) throw new Error('خطا در خواندن تاریخچه حقوق');
      const plist = await pRes.json();
      const idata = await iRes.json();
      const closed = (Array.isArray(plist) ? plist : []).filter(
        (p: FinancialPeriodOpt) => p.status === 'closed' || p.status === 'archived'
      );
      setPeriods(closed);
      setImports(idata.imports || []);
    } catch (e: any) {
      setError(e.message || 'خطا');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const handleUpload = async () => {
    if (!periodId) {
      alert('لطفاً دوره پرداخت را انتخاب کنید.');
      return;
    }
    if (!file) {
      alert('فایل اکسل را انتخاب کنید.');
      return;
    }
    setUploading(true);
    try {
      const token = localStorage.getItem('token');
      const formData = new FormData();
      formData.append('file', file);
      formData.append('financialPeriodId', periodId);
      formData.append('originalFileName', file.name);
      const res = await fetch(getApiUrl('driver-payroll/import-excel'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'خطا در آپلود');
      alert(`✅ ${data.message}\nردیف: ${data.rowCount}`);
      setFile(null);
      await refresh();
    } catch (e: any) {
      alert(`❌ ${e.message}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      {error && <div className="text-red-700 bg-red-50 border border-red-200 rounded p-3">{error}</div>}
      <div className="border rounded-lg p-4 bg-gray-50 space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">پرداختی کدام دوره؟</label>
          <select
            className="w-full border rounded-lg px-3 py-2"
            value={periodId}
            onChange={(e) => setPeriodId(e.target.value)}
            disabled={uploading || loading}
          >
            <option value="">— انتخاب دوره مالی —</option>
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.periodName} ({p.status})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">فایل اکسل حقوق (.xlsx)</label>
          <input
            type="file"
            accept=".xlsx,.xls"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
            disabled={uploading}
            className="w-full"
          />
          {file && <p className="text-sm text-gray-600 mt-1">{file.name}</p>}
        </div>
        <p className="text-xs text-gray-600 leading-relaxed">
          ستون بیمه = سهم ۷٪ کارگر. ناخالص پرداختی شرکت = جمع حقوق و مزایا + (همان بیمه × ۲۳/۷). آپلود مجدد برای
          همان دوره، داده قبلی آن دوره را جایگزین می‌کند.
        </p>
        <button
          type="button"
          onClick={handleUpload}
          disabled={uploading || !file || !periodId}
          className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          {uploading ? 'در حال ذخیره…' : 'بررسی و ذخیره در جدول حقوق'}
        </button>
      </div>
      <div>
        <div className="flex justify-between items-center mb-2">
          <h3 className="font-semibold text-gray-800">دوره‌های بارگذاری‌شده</h3>
          <button type="button" onClick={refresh} className="text-sm text-blue-600" disabled={loading}>
            بازخوانی
          </button>
        </div>
        {loading ? (
          <p className="text-gray-500 text-sm">در حال بارگذاری…</p>
        ) : imports.length === 0 ? (
          <p className="text-gray-500 text-sm">هنوز فایلی ثبت نشده است.</p>
        ) : (
          <div className="overflow-auto border rounded-lg">
            <table className="w-full text-sm text-right">
              <thead className="bg-gray-100">
                <tr>
                  <th className="p-2 border">دوره</th>
                  <th className="p-2 border">فایل</th>
                  <th className="p-2 border">ردیف</th>
                  <th className="p-2 border">زمان آپلود</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((row) => (
                  <tr key={row.id}>
                    <td className="p-2 border">{row.period_name || row.financial_period_id}</td>
                    <td className="p-2 border">{row.source_filename}</td>
                    <td className="p-2 border">{row.row_count}</td>
                    <td className="p-2 border">
                      {row.uploaded_at ? new Date(row.uploaded_at).toLocaleString('fa-IR') : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

// ============================================
// Import Excel Component
// ============================================
const ImportExcelButton: React.FC<{
  type: 'company-drivers' | 'company-vehicles' | 'personal-drivers' | 'personal-vehicles' | 'hr-excel';
  onImportSuccess: () => void;
}> = ({ type, onImportSuccess }) => {
  const [showDialog, setShowDialog] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<any>(null);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setFile(e.target.files[0]);
      setResult(null);
    }
  };

  const handleUpload = async () => {
    if (!file) {
      alert('لطفاً فایل اکسل را انتخاب کنید');
      return;
    }

    setUploading(true);
    setResult(null);

    try {
      console.log('🚀 [ImportExcel] Starting upload...', { type, fileName: file.name });
      
      const token = localStorage.getItem('token');
      const formData = new FormData();
      formData.append('file', file);

      let endpoint = '';
      switch (type) {
        case 'company-drivers':
          endpoint = 'drivers/import-excel';
          break;
        case 'company-vehicles':
          endpoint = 'vehicles/import-excel';
          break;
        case 'personal-drivers':
          endpoint = 'personal-drivers/import-excel';
          break;
        case 'personal-vehicles':
          endpoint = 'personal-vehicles/import-excel';
          break;
        case 'hr-excel':
          endpoint = 'hr/import-excel';
          break;
        default:
          throw new Error('نوع نامعتبر');
      }

      console.log('📡 [ImportExcel] Sending request to:', getApiUrl(endpoint));

      const response = await fetch(getApiUrl(endpoint), {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });

      console.log('📥 [ImportExcel] Response status:', response.status, response.statusText);

      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ [ImportExcel] Error response:', errorText);
        let errorData;
        try {
          errorData = JSON.parse(errorText);
        } catch {
          errorData = { message: errorText || 'خطا در آپلود فایل' };
        }
        throw new Error(errorData.message || 'خطا در آپلود فایل');
      }

      const responseText = await response.text();
      console.log('📦 [ImportExcel] Response text:', responseText);
      
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        console.error('❌ [ImportExcel] JSON parse error:', parseError);
        throw new Error('پاسخ سرور قابل پردازش نیست');
      }

      console.log('✅ [ImportExcel] Parsed data:', data);
      
      // Backend response structure: { message, results: { total, success, updated, skipped, errors: [] } }
      if (type === 'hr-excel') {
        setResult({ total: data.inserted, success: data.inserted, skipped: data.skippedErrors || 0 });
        alert(`✅ منابع انسانی: ${data.inserted} نفر بارگذاری شد`);
        setFile(null);
        setShowDialog(false);
        setUploading(false);
        return;
      }

      const results = data.results || data;
      setResult(results);
      
      const successCount = results.success || 0;
      const updatedCount = results.updated || 0;
      const skippedCount = results.skipped || 0;
      const errorCount = Array.isArray(results.errors) ? results.errors.length : (results.errors || 0);
      const totalCount = results.total || 0;
      
      console.log('📊 [ImportExcel] Import summary:', {
        total: totalCount,
        success: successCount,
        updated: updatedCount,
        skipped: skippedCount,
        errors: errorCount
      });
      
      alert(`✅ Import موفق!\n\nکل: ${totalCount}\nموفق: ${successCount}\nبه‌روزرسانی شده: ${updatedCount}\nرد شده: ${skippedCount}\nخطا: ${errorCount}`);
      
      if (errorCount > 0 && results.errors && Array.isArray(results.errors)) {
        console.error('❌ [ImportExcel] جزئیات خطاها:', results.errors);
        if (results.errors.length > 0) {
          const errorDetails = results.errors.slice(0, 5).map((e: any) => `ردیف ${e.row}: ${e.error}`).join('\n');
          console.warn('⚠️ [ImportExcel] نمونه خطاها:', errorDetails);
        }
      }
      
      console.log('🔄 [ImportExcel] Calling onImportSuccess...');
      // فراخوانی fetchData برای refresh کردن جدول
      await onImportSuccess();
      console.log('✅ [ImportExcel] Data refreshed');
      setFile(null);
      setShowDialog(false);
      console.log('✅ [ImportExcel] Import completed successfully');
    } catch (error: any) {
      console.error('❌ [ImportExcel] Error:', error);
      alert(`❌ خطا: ${error.message}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setShowDialog(true)}
        className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium"
      >
        📥 Import از اکسل
      </button>

      {showDialog && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-bold">
                Import {
                  type === 'hr-excel' ? 'منابع انسانی (Dim_Employee)' :
                  type === 'company-drivers' ? 'رانندگان شرکتی' :
                  type === 'company-vehicles' ? 'خودروهای شرکتی' :
                  type === 'personal-drivers' ? 'رانندگان شخصی' : 'خودروهای شخصی'
                } از اکسل
              </h2>
              <button
                onClick={() => { setShowDialog(false); setFile(null); setResult(null); }}
                className="text-gray-500 hover:text-gray-700 text-2xl"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  انتخاب فایل اکسل (.xlsx, .xls)
                </label>
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleFileSelect}
                  className="w-full px-3 py-2 border rounded-lg"
                  disabled={uploading}
                />
                {file && (
                  <p className="mt-2 text-sm text-gray-600">
                    فایل انتخاب شده: {file.name}
                  </p>
                )}
              </div>

              {type === 'hr-excel' && (
                <div className="bg-blue-50 p-3 rounded-lg text-sm text-blue-800">
                  شیت <strong>HR</strong> با ستون‌های <code className="text-xs">Dim_Employee.*</code> (همان خروجی Power Query).
                  راننده: پست شامل «راننده» در سنگین/واحد ترابری (یا سبک)؛ کارشناس همان واحد → اداری.
                </div>
              )}

              {type === 'company-drivers' && (
                <div className="bg-blue-50 p-3 rounded-lg text-sm text-blue-800">
                  <strong>ستون‌های مورد نیاز:</strong>
                  <ul className="list-disc list-inside mt-2 space-y-1">
                    <li><strong>کد پرسنلی</strong> (اجباری) - نام‌های قابل قبول: "کد پرسنلی", "کدپرسنلی", "employee_id", "employeeId"</li>
                    <li><strong>نام</strong> (اجباری) - نام‌های قابل قبول: "نام", "name"</li>
                    <li><strong>کد ملی</strong> (اختیاری) - نام‌های قابل قبول: "کد ملی", "کدملی", "national_id", "nationalId"</li>
                    <li><strong>نام پدر</strong> (اختیاری) - نام‌های قابل قبول: "نام پدر", "father_name", "fatherName"</li>
                    <li><strong>موبایل</strong> (اختیاری) - نام‌های قابل قبول: "موبایل", "شماره موبایل", "mobile"</li>
                    <li><strong>تلفن محل کار</strong> (اختیاری) - نام‌های قابل قبول: "تلفن محل کار", "تلفن کار", "work_phone", "workPhone"</li>
                    <li><strong>تلفن منزل</strong> (اختیاری) - نام‌های قابل قبول: "تلفن منزل", "تلفن خانه", "home_phone", "homePhone"</li>
                    <li><strong>عنوان شغلی</strong> (اختیاری) - نام‌های قابل قبول: "عنوان شغلی", "شغل", "job_title", "jobTitle"</li>
                    <li><strong>محل کار</strong> (اختیاری) - نام‌های قابل قبول: "محل کار", "work_location", "workLocation"</li>
                    <li><strong>شماره گواهینامه</strong> (اختیاری) - نام‌های قابل قبول: "شماره گواهینامه", "گواهینامه", "license_number", "licenseNumber"</li>
                    <li><strong>نوع گواهینامه</strong> (اختیاری) - نام‌های قابل قبول: "نوع گواهینامه", "license_type", "licenseType"</li>
                    <li><strong>تاریخ استخدام</strong> (اختیاری) - نام‌های قابل قبول: "تاریخ استخدام", "hire_date", "hireDate"</li>
                    <li><strong>تاریخ انقضای گواهینامه</strong> (اختیاری) - نام‌های قابل قبول: "تاریخ انقضای گواهینامه", "license_expiry_date", "licenseExpiryDate"</li>
                  </ul>
                  <p className="mt-2 text-xs text-blue-700">
                    ⚠️ توجه: اگر راننده با کد پرسنلی یا کد ملی موجود باشد، اطلاعات به‌روزرسانی می‌شود
                  </p>
                </div>
              )}

              {type === 'company-vehicles' && (
                <div className="bg-blue-50 p-3 rounded-lg text-sm text-blue-800">
                  <strong>ستون‌های مورد نیاز:</strong>
                  <ul className="list-disc list-inside mt-2 space-y-1">
                    <li><strong>مدل</strong> (اجباری) - نام‌های قابل قبول: "مدل", "model"</li>
                    <li><strong>برند</strong> (اختیاری) - نام‌های قابل قبول: "برند", "brand"</li>
                    <li><strong>نوع</strong> (اختیاری) - نام‌های قابل قبول: "نوع", "type", "vehicle_type", "vehicleType"</li>
                    <li><strong>بخش اول پلاک</strong> (اختیاری) - نام‌های قابل قبول: "بخش اول پلاک", "پلاک بخش اول", "plate_part1", "platePart1"</li>
                    <li><strong>حرف پلاک</strong> (اختیاری) - نام‌های قابل قبول: "حرف پلاک", "پلاک حرف", "plate_letter", "plateLetter"</li>
                    <li><strong>بخش دوم پلاک</strong> (اختیاری) - نام‌های قابل قبول: "بخش دوم پلاک", "پلاک بخش دوم", "plate_part2", "platePart2"</li>
                    <li><strong>کد شهر پلاک</strong> (اختیاری) - نام‌های قابل قبول: "کد شهر پلاک", "پلاک کد شهر", "plate_city_code", "plateCityCode"</li>
                    <li><strong>VIN</strong> (اختیاری) - نام‌های قابل قبول: "VIN", "vin", "شماره VIN", "شمارهVIN"</li>
                    <li><strong>شماره سریال</strong> (اختیاری) - نام‌های قابل قبول: "شماره سریال", "serial_number", "serialNumber"</li>
                    <li><strong>کد خودرو</strong> (اختیاری) - نام‌های قابل قبول: "کد خودرو", "vehicle_code", "vehicleCode"</li>
                    <li><strong>شرکت هولدینگ</strong> (اختیاری) - نام‌های قابل قبول: "شرکت هولدینگ", "holding_company", "holdingCompany"</li>
                    <li><strong>شرکت میهن</strong> (اختیاری) - نام‌های قابل قبول: "شرکت میهن", "mihan_company", "mihanCompany"</li>
                    <li><strong>دسته خودرو</strong> (اختیاری) - نام‌های قابل قبول: "دسته خودرو", "vehicle_category", "vehicleCategory"</li>
                    <li><strong>سال</strong> (اختیاری) - نام‌های قابل قبول: "سال", "year"</li>
                    <li><strong>وضعیت</strong> (اختیاری) - نام‌های قابل قبول: "وضعیت", "status"</li>
                  </ul>
                  <p className="mt-2 text-xs text-blue-700">
                    ⚠️ توجه: اگر خودرو با VIN یا کد خودرو موجود باشد، اطلاعات به‌روزرسانی می‌شود
                  </p>
                </div>
              )}

              {type === 'personal-drivers' && (
                <div className="bg-blue-50 p-3 rounded-lg text-sm text-blue-800">
                  <strong>ستون‌های مورد نیاز (نام ستون‌ها باید دقیقاً مطابق زیر باشد):</strong>
                  <ul className="list-disc list-inside mt-2 space-y-1">
                    <li><strong>کد ملی</strong> (اجباری) - نام‌های قابل قبول: "کد ملی", "کدملی", "national_id", "nationalId"</li>
                    <li><strong>نام</strong> (اجباری) - نام‌های قابل قبول: "نام", "name"</li>
                    <li><strong>موبایل</strong> (اختیاری) - اگر خالی باشد، بعداً از کاربر گرفته می‌شود</li>
                    <li><strong>کد هوشمند راننده</strong> (اختیاری) - اگر خالی باشد، بعداً از کاربر گرفته می‌شود</li>
                  </ul>
                  <p className="mt-2 text-xs text-blue-700">
                    ⚠️ توجه: نام ستون‌ها در اکسل باید دقیقاً مطابق یکی از نام‌های بالا باشد (بدون فاصله اضافی یا کاراکتر خاص)
                  </p>
                  <p className="mt-1 text-xs text-green-700">
                    ✅ اگر موبایل یا کد هوشمند راننده خالی باشد، در زمان تخصیص از کاربر سوال می‌شود
                  </p>
                </div>
              )}

              {type === 'personal-vehicles' && (
                <div className="bg-blue-50 p-3 rounded-lg text-sm text-blue-800">
                  <strong>ستون‌های مورد نیاز:</strong>
                  <ul className="list-disc list-inside mt-2 space-y-1">
                    <li>کد هوشمند کامیون (اجباری)</li>
                    <li>بخش اول پلاک (اجباری)</li>
                    <li>حرف پلاک (اجباری)</li>
                    <li>بخش دوم پلاک (اجباری)</li>
                    <li>کد شهر پلاک (اجباری)</li>
                    <li>نوع خودرو (اجباری)</li>
                    <li>کاربرد خودرو (اختیاری)</li>
                  </ul>
                </div>
              )}

              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => { setShowDialog(false); setFile(null); setResult(null); }}
                  className="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300"
                  disabled={uploading}
                >
                  انصراف
                </button>
                <button
                  onClick={handleUpload}
                  disabled={!file || uploading}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                >
                  {uploading ? 'در حال آپلود...' : 'آپلود و Import'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default AdminResourceManagement;

