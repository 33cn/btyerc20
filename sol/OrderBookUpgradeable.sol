// SPDX-License-Identifier: Apache-2.0
/*

  Copyright 2025 ZeroEx Intl.

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.

*/

/**
 * @notice OrderBookUpgradeable 合约使用注意事项
 * @dev 以下是使用本合约时需要注意的重要事项
 * 
 * =========================================
 * 1. 合约部署和初始化
 * =========================================
 * - 使用 Solidity 0.8.0 或更高版本编译
 * - 部署时需指定初始允许交易的 Token 列表
 * - 必须通过 UUPS 代理模式部署，支持后续升级
 * - 初始化函数：initialize(address[] memory initialTokens) 仅能调用一次
 * 
 * =========================================
 * 2. 权限管理
 * =========================================
 * - 合约所有者拥有最高权限，建议使用多重签名钱包
 * - 所有者可执行：添加/移除 Token、暂停/恢复合约、升级合约
 * - 普通用户可执行：创建订单、撮合交易、取消自己的订单
 * - 只能交易允许列表中的 Token
 * 
 * =========================================
 * 3. 订单管理
 * =========================================
 * - 创建买单时需确保 msg.value 足够支付所需 ETH
 * - 创建卖单时需先授权代币转移或使用 Permit 机制
 * - 撮合交易时订单必须处于 ACTIVE 状态
 * - 只能取消自己创建的活跃订单
 * - 取消订单会退还未成交部分的资产
 * - **Token Permit 支持**：
 *   - 支持 Permit 机制的 Token 可在同一交易中完成授权和订单操作
 *   - 不支持 Permit 的 Token 需要提前通过 approve 函数授权
 *   - 吃单时，Permit 可用于同一交易中的授权和撮合
 * 
 * =========================================
 * 4. 安全注意事项
 * =========================================
 * - 合约使用 nonReentrant 修饰符防止重入攻击
 * - 所有外部函数都有严格的参数验证
 * - 升级前需仔细测试新实现，确保状态变量兼容性
 * - 定期进行安全审计和检查
 * 
 * =========================================
 * 5. 事件监听
 * =========================================
 * - 客户端应监听所有事件以同步订单状态
 * - 通过 OrderCreated/OrderFilled/OrderCancelled 等事件跟踪订单生命周期
 * - 建议实现高效的事件过滤机制
 * 
 * =========================================
 * 6. 最佳实践
 * =========================================
 * - 实现完整的事件监听和本地缓存机制
 * - 定期与链上数据同步
 * - 提供清晰的用户反馈
 * - 监控合约状态和异常事件
 * - 遵循安全最佳实践
 * 
 * 详细说明请参考 ORDERBOOK_NOTICE.md 文件
 */

pragma solidity ^0.8.0;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";

/// @title OrderBookUpgradeable - ETH 和 ERC20 代币之间的限价订单簿（可升级版本）
/// @notice 支持创建买单/卖单、撮合交易、订单管理
contract OrderBookUpgradeable is Initializable, ReentrancyGuardUpgradeable, OwnableUpgradeable, UUPSUpgradeable {
    using SafeERC20 for IERC20;

    // ============ 枚举 ============

    /// @notice 订单类型
    enum OrderType {
        BUY,  // 用 ETH 买 Token
        SELL  // 用 Token 卖出获得 ETH
    }

    /// @notice 订单状态
    enum OrderStatus {
        ACTIVE,      // 活跃
        FILLED,      // 完全成交
        CANCELLED,   // 已取消
        EXPIRED      // 已过期
    }

    // ============ 结构体 ============

    /// @notice 订单结构
    struct Order {
        uint256 orderId;           // 订单唯一 ID
        address maker;             // 订单创建者
        address token;             // ERC20 代币地址
        OrderType orderType;       // BUY 或 SELL
        uint256 price;             // 价格（1 token 需要多少 wei 的 ETH）
        uint256 amount;            // 代币数量
        uint256 filledAmount;      // 已成交数量
        uint256 timestamp;         // 创建时间
        OrderStatus status;        // 订单状态
    }

    // ============ 状态变量 ============    

    /// @notice 合约暂停状态
    bool public paused;

    /// @notice 订单计数器
    uint256 public orderCounter;

    /// @notice 订单 ID => 订单信息
    mapping(uint256 => Order) public orders;

    /// @notice 用户地址 => 订单 ID 列表
    mapping(address => uint256[]) public userOrders;

    /// @notice 允许交易的 Token 地址映射
    mapping(address => bool) public allowedTokens;

    /// @notice 允许交易的 Token 地址列表
    address[] public allowedTokensList;
    
    /// @notice Token 地址 => Token 精度（小数位数）
    mapping(address => uint8) public tokenDecimals;

    // ============ 价格和数量限制已移除 ============

    // ============ 新的订单簿存储结构 ============

    /// @notice Token 地址 => 价格 => 订单 ID 列表 (用于快速查找同一价格的订单)
    mapping(address => mapping(uint256 => uint256[])) public buyOrdersByPrice;
    mapping(address => mapping(uint256 => uint256[])) public sellOrdersByPrice;

    /// @notice Token 地址 => 买单价格列表 (按从高到低排序)
    mapping(address => uint256[]) public buyPrices;
    /// @notice Token 地址 => 卖单价格列表 (按从低到高排序)
    mapping(address => uint256[]) public sellPrices;

    /// @notice Token 地址 => 价格 => 是否已存在于价格列表中
    mapping(address => mapping(uint256 => bool)) public buyPriceExists;
    mapping(address => mapping(uint256 => bool)) public sellPriceExists;
    
    /// @notice Token 地址 => 买单 ID 列表
    mapping(address => uint256[]) public buyOrderIds;
    
    /// @notice Token 地址 => 卖单 ID 列表
    mapping(address => uint256[]) public sellOrderIds;

    // ============ 事件 ============

    /// @notice 订单创建事件
    event OrderCreated(
        uint256 indexed orderId,
        address indexed maker,
        address indexed token,
        OrderType orderType,
        uint256 price,
        uint256 amount,
        uint256 timestamp
    );

    /// @notice 订单成交事件
    event OrderFilled(
        uint256 indexed orderId,
        address indexed taker,
        uint256 fillAmount,
        uint256 remainingAmount,
        uint256 timestamp
    );

    /// @notice 订单完全成交事件
    event OrderFullyFilled(
        uint256 indexed orderId,
        uint256 timestamp
    );

    /// @notice 订单取消事件
    event OrderCancelled(
        uint256 indexed orderId,
        address indexed maker,
        uint256 refundedAmount,
        uint256 timestamp
    );

    /// @notice Token 被添加到允许列表事件
    event TokenAdded(
        address indexed token,
        uint256 timestamp
    );

    /// @notice Token 被从允许列表移除事件
    event TokenRemoved(
        address indexed token,
        uint256 timestamp
    );

    // ============ 错误 ============

    error InvalidAmount();
    error InvalidPrice();
    error InvalidToken();
    error InsufficientETH();
    error TransferFailed();
    error InsufficientTokenBalance();
    error InsufficientTokenAllowance();
    error OrderNotFound();
    error OrderNotActive();
    error UnauthorizedCancellation();
    error InvalidFillAmount();
    error OrderAlreadyFilled();
    error NotOwner();
    error TokenAlreadyAllowed();
    error TokenNotAllowed();
    error ContractPaused();
    error ContractNotPaused();

    // ============ 初始化函数 ============

    /// @notice 初始化函数，替代构造函数
    /// @param initialTokens 初始允许交易的 Token 地址列表
    function initialize(address[] memory initialTokens) public initializer {
        // 初始化继承的合约
        __ReentrancyGuard_init();
        __Ownable_init(msg.sender);
        __UUPSUpgradeable_init();
        
        paused = false; // 初始状态为未暂停
        orderCounter = 0;
        
        // 添加初始 Token 到允许列表
        for (uint256 i = 0; i < initialTokens.length; i++) {
            _addToken(initialTokens[i]);
        }
    }

    // ============ 修饰符 ============

    /// @notice 检查合约是否未暂停的修饰符
    modifier whenNotPaused() {
        if (paused) {
            revert ContractPaused();
        }
        _;
    }

    /// @notice 检查合约是否已暂停的修饰符
    modifier whenPaused() {
        if (!paused) {
            revert ContractNotPaused();
        }
        _;
    }

    /// @notice 检查Token是否在允许交易列表中的修饰符
    modifier allowedToken(address token) {
        if (!allowedTokens[token]) {
            revert InvalidToken();
        }
        _;
    }

    /// @notice 检查订单ID是否有效的修饰符
    modifier validOrder(uint256 orderId) {
        if (orderId == 0 || orderId > orderCounter) {
            revert OrderNotFound();
        }
        _;
    }

    // ============ UUPS升级权限控制 ============

    /// @notice UUPS升级权限控制，只有所有者可以升级
    /// @param newImplementation 新的实现合约地址
    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {}

    // ============ 外部函数 ============

    /// @notice 添加允许交易的 Token
    /// @param token ERC20 代币地址
    function addToken(address token) external payable {
        // 要求支付 100 ETH 作为费用
        uint256 requiredFee = 100 ether;
        if (msg.value < requiredFee) {
            revert InsufficientETH();
        }
        
        // 将 ETH 转账给合约所有者
        (bool success, ) = owner().call{value: msg.value}("");
        if (!success) {
            revert TransferFailed();
        }
        
        _addToken(token);
    }

    /// @notice 移除允许交易的 Token
    /// @param token ERC20 代币地址
    function removeToken(address token) external onlyOwner {
        if (!allowedTokens[token]) {
            revert TokenNotAllowed();
        }
        
        // 从映射中移除
        allowedTokens[token] = false;
        
        // 从列表中移除
        for (uint256 i = 0; i < allowedTokensList.length; i++) {
            if (allowedTokensList[i] == token) {
                // 将最后一个元素移到当前位置，然后删除最后一个元素
                allowedTokensList[i] = allowedTokensList[allowedTokensList.length - 1];
                allowedTokensList.pop();
                break;
            }
        }
        
        emit TokenRemoved(token, block.timestamp);
    }

    /// @notice 获取允许交易的 Token 数量
    /// @return 允许交易的 Token 数量
    function getAllowedTokensCount() external view returns (uint256) {
        return allowedTokensList.length;
    }

    /// @notice 获取允许交易的所有 Token 地址
    /// @return 允许交易的 Token 地址列表
    function getAllowedTokens() external view returns (address[] memory) {
        return allowedTokensList;
    }

    /// @notice 检查 Token 是否允许交易
    /// @param token ERC20 代币地址
    /// @return 是否允许交易
    function isTokenAllowed(address token) external view returns (bool) {
        return allowedTokens[token];
    }

    /// @notice 暂停合约
    function pause() external onlyOwner whenNotPaused {
        paused = true;
    }

    /// @notice 恢复合约
    function unpause() external onlyOwner whenPaused {
        paused = false;
    }

    // ============ 内部函数 ============

    /// @notice 内部函数：添加 Token 到允许列表
    /// @param token ERC20 代币地址
    function _addToken(address token) internal {
        if (token == address(0)) {
            revert InvalidToken();
        }
        
        if (allowedTokens[token]) {
            revert TokenAlreadyAllowed();
        }
        
        // 获取并存储代币精度
        uint8 decimals;
        try IERC20Metadata(token).decimals() returns (uint8 _decimals) {
            decimals = _decimals;
        } catch {
            // 如果获取失败，默认使用 18 位小数
            decimals = 18;
        }
        
        allowedTokens[token] = true;
        allowedTokensList.push(token);
        tokenDecimals[token] = decimals;
        
        emit TokenAdded(token, block.timestamp);
    }

    /// @notice 内部函数：将买单价格插入到已排序的价格列表中（从高到低）
    /// @param token ERC20 代币地址
    /// @param price 价格（1 token 需要多少 wei 的 ETH）
    function _insertBuyPrice(address token, uint256 price) internal {
        // 如果价格已经存在，不需要插入
        if (buyPriceExists[token][price]) {
            return;
        }

        uint256[] storage prices = buyPrices[token];
        uint256 insertIndex = 0;

        // 找到插入位置：从高到低排序
        while (insertIndex < prices.length && prices[insertIndex] > price) {
            insertIndex++;
        }

        // 插入价格
        prices.push(0); // 扩展数组
        for (uint256 i = prices.length - 1; i > insertIndex; i--) {
            prices[i] = prices[i - 1];
        }
        prices[insertIndex] = price;

        // 标记价格已存在
        buyPriceExists[token][price] = true;
    }

    /// @notice 内部函数：将卖单价格插入到已排序的价格列表中（从低到高）
    /// @param token ERC20 代币地址
    /// @param price 价格（1 token 需要多少 wei 的 ETH）
    function _insertSellPrice(address token, uint256 price) internal {
        // 如果价格已经存在，不需要插入
        if (sellPriceExists[token][price]) {
            return;
        }

        uint256[] storage prices = sellPrices[token];
        uint256 insertIndex = 0;

        // 找到插入位置：从低到高排序
        while (insertIndex < prices.length && prices[insertIndex] < price) {
            insertIndex++;
        }

        // 插入价格
        prices.push(0); // 扩展数组
        for (uint256 i = prices.length - 1; i > insertIndex; i--) {
            prices[i] = prices[i - 1];
        }
        prices[insertIndex] = price;

        // 标记价格已存在
        sellPriceExists[token][price] = true;
    }

    /// @notice 内部函数：从买单价格列表中移除价格
    function _removeBuyPrice(address token, uint256 price) internal {
        // 如果价格不存在，不需要移除
        if (!buyPriceExists[token][price]) {
            return;
        }

        uint256[] storage prices = buyPrices[token];
        uint256 removeIndex = 0;

        // 找到要移除的价格索引
        while (removeIndex < prices.length && prices[removeIndex] != price) {
            removeIndex++;
        }

        // 如果找到了价格，移除它
        if (removeIndex < prices.length) {
            for (uint256 i = removeIndex; i < prices.length - 1; i++) {
                prices[i] = prices[i + 1];
            }
            prices.pop();

            // 标记价格不存在
            buyPriceExists[token][price] = false;
        }
    }

    /// @notice 内部函数：从卖单价格列表中移除价格
    function _removeSellPrice(address token, uint256 price) internal {
        // 如果价格不存在，不需要移除
        if (!sellPriceExists[token][price]) {
            return;
        }

        uint256[] storage prices = sellPrices[token];
        uint256 removeIndex = 0;

        // 找到要移除的价格索引
        while (removeIndex < prices.length && prices[removeIndex] != price) {
            removeIndex++;
        }

        // 如果找到了价格，移除它
        if (removeIndex < prices.length) {
            for (uint256 i = removeIndex; i < prices.length - 1; i++) {
                prices[i] = prices[i + 1];
            }
            prices.pop();

            // 标记价格不存在
            sellPriceExists[token][price] = false;
        }
    }
    
    /// @notice 内部函数：从价格映射中移除订单
    /// @param token 代币地址
    /// @param price 价格
    /// @param orderId 订单ID
    /// @param orderType 订单类型
    function _removeOrderFromPriceMapping(
        address token,
        uint256 price,
        uint256 orderId,
        OrderType orderType
    ) internal {
        if (orderType == OrderType.BUY) {
            // 从买单价格映射中移除订单
            uint256[] storage ordersAtPrice = buyOrdersByPrice[token][price];
            
            // 查找订单索引
            uint256 removeIndex = ordersAtPrice.length;
            for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                if (ordersAtPrice[i] == orderId) {
                    removeIndex = i;
                    break;
                }
            }
            
            // 如果找到了订单，移除它
            if (removeIndex < ordersAtPrice.length) {
                // 将最后一个元素移到当前位置
                ordersAtPrice[removeIndex] = ordersAtPrice[ordersAtPrice.length - 1];
                // 删除最后一个元素
                ordersAtPrice.pop();
                
                // 检查该价格下是否还有活跃订单
                bool hasActiveOrders = false;
                for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                    if (orders[ordersAtPrice[i]].status == OrderStatus.ACTIVE) {
                        hasActiveOrders = true;
                        break;
                    }
                }
                
                // 如果没有活跃订单，移除价格
                if (!hasActiveOrders) {
                    _removeBuyPrice(token, price);
                }
            }
        } else {
            // 从卖单价格映射中移除订单
            uint256[] storage ordersAtPrice = sellOrdersByPrice[token][price];
            
            // 查找订单索引
            uint256 removeIndex = ordersAtPrice.length;
            for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                if (ordersAtPrice[i] == orderId) {
                    removeIndex = i;
                    break;
                }
            }
            
            // 如果找到了订单，移除它
            if (removeIndex < ordersAtPrice.length) {
                // 将最后一个元素移到当前位置
                ordersAtPrice[removeIndex] = ordersAtPrice[ordersAtPrice.length - 1];
                // 删除最后一个元素
                ordersAtPrice.pop();
                
                // 检查该价格下是否还有活跃订单
                bool hasActiveOrders = false;
                for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                    if (orders[ordersAtPrice[i]].status == OrderStatus.ACTIVE) {
                        hasActiveOrders = true;
                        break;
                    }
                }
                
                // 如果没有活跃订单，移除价格
                if (!hasActiveOrders) {
                    _removeSellPrice(token, price);
                }
            }
        }
    }

    /// @notice 创建买单（用 ETH 购买 Token）
    /// @param token ERC20 代币地址
    /// @param price 价格（1 token 需要多少 wei 的 ETH）
    /// @param amount 想要购买的代币数量
    /// @return orderId 订单 ID
    function createBuyOrder(
        address token,
        uint256 price,
        uint256 amount
    ) external payable nonReentrant whenNotPaused allowedToken(token) returns (uint256 orderId) {
        // 验证参数
        if (token == address(0)) revert InvalidToken();
        if (price == 0) revert InvalidPrice();
        if (amount == 0) revert InvalidAmount();

        // 计算所需 ETH，使用代币实际精度
        uint8 decimals = tokenDecimals[token];
        uint256 decimalsFactor = 10 ** decimals;
        uint256 requiredETH = (price * amount) / decimalsFactor;
        if (requiredETH == 0) revert InvalidAmount();
        if (msg.value < requiredETH) revert InsufficientETH();

        // 创建订单
        orderId = ++orderCounter;
        orders[orderId] = Order({
            orderId: orderId,
            maker: msg.sender,
            token: token,
            orderType: OrderType.BUY,
            price: price,
            amount: amount,
            filledAmount: 0,
            timestamp: block.timestamp,
            status: OrderStatus.ACTIVE
        });

        // 记录订单
        userOrders[msg.sender].push(orderId);
        buyOrderIds[token].push(orderId);

        // 添加到按价格索引的订单列表
        buyOrdersByPrice[token][price].push(orderId);

        // 使用已实现的插入函数将价格插入到排序列表中
        _insertBuyPrice(token, price);

        // 退还多余的 ETH
        if (msg.value > requiredETH) {
            (bool success, ) = msg.sender.call{value: msg.value - requiredETH}("");
            require(success, "ETH refund failed");
        }

        emit OrderCreated(
            orderId,
            msg.sender,
            token,
            OrderType.BUY,
            price,
            amount,
            block.timestamp
        );
    }



    /// @notice 创建卖单（用 Token 换取 ETH）- 支持 Permit 机制
    /// @param token ERC20 代币地址
    /// @param price 价格（1 token 需要多少 wei 的 ETH）
    /// @param amount 想要卖出的代币数量
    /// @param permit 可选的 Permit 数据（签名授权）
    /// @return orderId 订单 ID
    function createSellOrder(
        address token,
        uint256 price,
        uint256 amount,
        bytes calldata permit
    ) external nonReentrant whenNotPaused allowedToken(token) returns (uint256 orderId) {
        // 验证参数
        if (token == address(0)) revert InvalidToken();
        if (price == 0) revert InvalidPrice();
        if (amount == 0) revert InvalidAmount();

        IERC20 tokenContract = IERC20(token);

        // 检查余额
        if (tokenContract.balanceOf(msg.sender) < amount) {
            revert InsufficientTokenBalance();
        }

        // 如果提供了 Permit 数据，使用 Permit 机制授权
            if (permit.length > 0) {
                // 直接传递permit数据，不解析
                address contractAddr = address(this);
                assembly {
                    let ptr := mload(0x40)
                    // 写入permit函数选择器（4字节）
                    mstore8(add(ptr, 0x00), 0xd5)
                    mstore8(add(ptr, 0x01), 0x05)
                    mstore8(add(ptr, 0x02), 0xac)
                    mstore8(add(ptr, 0x03), 0xcf)
                    // 写入owner（caller） - 32字节
                    mstore(add(ptr, 0x04), caller())
                    // 写入spender（合约地址） - 32字节
                    mstore(add(ptr, 0x24), contractAddr)
                    // 写入amount - 32字节
                    mstore(add(ptr, 0x44), amount)
                    // 写入deadline - 32字节
                    mstore(add(ptr, 0x64), 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)
                    // 解析并调整签名顺序：r、s、v -> v、r、s
                    // JavaScript生成的签名顺序是 r(32) + s(32) + v(1)，共65字节
                    // permit函数期望的顺序是 v, r, s，每个参数32字节
                    
                    // 读取 r（前32字节）
                    let r_val := calldataload(add(permit.offset, 0x00))
                    // 读取 s（接下来的32字节）
                    let s_val := calldataload(add(permit.offset, 0x20))
                    // 读取 v（最后1字节）
                    let v_val := byte(0, calldataload(add(permit.offset, 0x40)))
                    
                    // 按照 v、r、s 的顺序写入内存，每个参数32字节
                    mstore(add(ptr, 0x84), v_val)         // v 占据32字节（uint8会自动扩展）
                    mstore(add(ptr, 0xa4), r_val)         // r 占据32字节
                    mstore(add(ptr, 0xc4), s_val)         // s 占据32字节
                    // 调用token合约的permit函数
                    let result := call(
                        gas(),
                        token,
                        0,
                        ptr,
                        0xe4, // 总数据长度：4 + 32*7 = 228 bytes = 0xe4
                        0,
                        0
                    )
                    if iszero(result) {
                        returndatacopy(0, 0, returndatasize())
                        revert(0, returndatasize())
                    }
                }
            } else {
                // 检查授权
                if (IERC20(token).allowance(msg.sender, address(this)) < amount) {
                    revert InsufficientTokenAllowance();
                }
            }

        // 转移代币到合约托管
        tokenContract.safeTransferFrom(msg.sender, address(this), amount);

        // 创建订单
        orderId = ++orderCounter;
        orders[orderId] = Order({
            orderId: orderId,
            maker: msg.sender,
            token: token,
            orderType: OrderType.SELL,
            price: price,
            amount: amount,
            filledAmount: 0,
            timestamp: block.timestamp,
            status: OrderStatus.ACTIVE
        });

        // 记录订单
        userOrders[msg.sender].push(orderId);
        sellOrderIds[token].push(orderId);

        // 添加到按价格索引的订单列表
        sellOrdersByPrice[token][price].push(orderId);

        // 使用已实现的插入函数将价格插入到排序列表中
        _insertSellPrice(token, price);

        emit OrderCreated(
            orderId,
            msg.sender,
            token,
            OrderType.SELL,
            price,
            amount,
            block.timestamp
        );
    }

    /// @notice 撮合交易（吃单）- 支持 Permit 机制
    /// @param orderId 订单 ID
    /// @param fillAmount 成交数量
    /// @param permit 可选的 Permit 数据（签名授权）
    /// @return executedAmount 实际成交数量
    function fillOrder(
        uint256 orderId,
        uint256 fillAmount,
        bytes calldata permit
    ) external payable nonReentrant whenNotPaused validOrder(orderId) returns (uint256 executedAmount) {
        Order storage order = orders[orderId];

        // 验证订单状态
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();
        if (fillAmount == 0) revert InvalidFillAmount();

        // 计算可成交数量
        uint256 remainingAmount = order.amount - order.filledAmount;
        executedAmount = fillAmount > remainingAmount ? remainingAmount : fillAmount;

        if (executedAmount == 0) revert OrderAlreadyFilled();

        // 计算所需资产，使用代币实际精度
        uint256 requiredAsset = (order.price * executedAmount) / (10 ** tokenDecimals[order.token]);

        if (order.orderType == OrderType.BUY) {
            // 吃买单：Taker 卖 Token 给 Maker
            // Taker 提供 Token，获得 ETH
            IERC20 tokenContract = IERC20(order.token);

            // 检查 Taker 的余额
            if (tokenContract.balanceOf(msg.sender) < executedAmount) {
                revert InsufficientTokenBalance();
            }

            // 如果提供了 Permit 数据，使用 Permit 机制授权
            if (permit.length > 0) {
                // 直接传递permit数据，不解析
                address contractAddr = address(this);
                address orderToken = order.token;
                assembly {
                    let ptr := mload(0x40)
                    // 写入permit函数选择器（4字节）
                    mstore8(add(ptr, 0x00), 0xd5)
                    mstore8(add(ptr, 0x01), 0x05)
                    mstore8(add(ptr, 0x02), 0xac)
                    mstore8(add(ptr, 0x03), 0xcf)
                    // 写入owner（caller） - 32字节
                    mstore(add(ptr, 0x04), caller())
                    // 写入spender（合约地址） - 32字节
                    mstore(add(ptr, 0x24), contractAddr)
                    // 写入amount - 32字节
                    mstore(add(ptr, 0x44), executedAmount)
                    // 写入deadline - 32字节
                    mstore(add(ptr, 0x64), 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)
                    // 解析并调整签名顺序：r、s、v -> v、r、s
                    // JavaScript生成的签名顺序是 r(32) + s(32) + v(1)，共65字节
                    // permit函数期望的顺序是 v, r, s，每个参数32字节
                    
                    // 读取 r（前32字节）
                    let r_val := calldataload(add(permit.offset, 0x00))
                    // 读取 s（接下来的32字节）
                    let s_val := calldataload(add(permit.offset, 0x20))
                    // 读取 v（最后1字节）
                    let v_val := byte(0, calldataload(add(permit.offset, 0x40)))
                    
                    // 按照 v、r、s 的顺序写入内存，每个参数32字节
                    mstore(add(ptr, 0x84), v_val)         // v 占据32字节（uint8会自动扩展）
                    mstore(add(ptr, 0xa4), r_val)         // r 占据32字节
                    mstore(add(ptr, 0xc4), s_val)         // s 占据32字节
                    // 调用token合约的permit函数
                    let result := call(
                        gas(),
                        orderToken,
                        0,
                        ptr,
                        0xe4, // 总数据长度：4 + 32*7 = 228 bytes = 0xe4
                        0,
                        0
                    )
                    if iszero(result) {
                        returndatacopy(0, 0, returndatasize())
                        revert(0, returndatasize())
                    }
                }
            } else {
                // 检查授权
                if (tokenContract.allowance(msg.sender, address(this)) < executedAmount) {
                    revert InsufficientTokenAllowance();
                }
            }

            // 转移 Token 从 Taker 到 Maker
            tokenContract.safeTransferFrom(msg.sender, order.maker, executedAmount);

            // 转移 ETH 从合约到 Taker
            (bool success, ) = msg.sender.call{value: requiredAsset}("");
            require(success, "ETH transfer to taker failed");

        } else {
            // 吃卖单：Taker 买 Token 从 Maker
            // Taker 提供 ETH，获得 Token
            if (msg.value < requiredAsset) revert InsufficientETH();

            // 转移 Token 从合约到 Taker
            IERC20(order.token).safeTransfer(msg.sender, executedAmount);

            // 转移 ETH 从 Taker 到 Maker
            (bool success, ) = order.maker.call{value: requiredAsset}("");
            require(success, "ETH transfer to maker failed");

            // 退还多余的 ETH
            if (msg.value > requiredAsset) {
                (success, ) = msg.sender.call{value: msg.value - requiredAsset}("");
                require(success, "ETH refund failed");
            }
        }

        // 更新订单状态
        order.filledAmount += executedAmount;
        remainingAmount = order.amount - order.filledAmount;

        emit OrderFilled(
            orderId,
            msg.sender,
            executedAmount,
            remainingAmount,
            block.timestamp
        );

        // 如果完全成交，更新状态并移除订单
        if (remainingAmount == 0) {
            order.status = OrderStatus.FILLED;
            emit OrderFullyFilled(orderId, block.timestamp);
            
            // 移除订单从价格映射中
            if (order.orderType == OrderType.BUY) {
                _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.BUY);
            } else {
                _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.SELL);
            }
        }
    }


    /// @notice 取消订单
    /// @param orderId 订单 ID
    function cancelOrder(uint256 orderId) external nonReentrant whenNotPaused validOrder(orderId) {
        Order storage order = orders[orderId];

        // 验证权限
        if (order.maker != msg.sender) revert UnauthorizedCancellation();
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();

        // 计算未成交数量
        uint256 remainingAmount = order.amount - order.filledAmount;
        uint256 refundedAmount = 0;

        if (order.orderType == OrderType.BUY) {
            // 退还 ETH，使用代币实际精度
            uint8 decimals = tokenDecimals[order.token];
            uint256 decimalsFactor = 10 ** decimals;
            refundedAmount = (order.price * remainingAmount) / decimalsFactor;
            (bool success, ) = order.maker.call{value: refundedAmount}("");
            require(success, "ETH refund failed");
        } else {
            // 退还 Token
            refundedAmount = remainingAmount;
            IERC20(order.token).safeTransfer(order.maker, remainingAmount);
        }

        // 更新状态
        order.status = OrderStatus.CANCELLED;
        
        // 移除订单从价格映射中
        if (order.orderType == OrderType.BUY) {
            _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.BUY);
        } else {
            _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.SELL);
        }

        emit OrderCancelled(orderId, order.maker, refundedAmount, block.timestamp);
    }

    // ============ 查询函数 ============

    /// @notice 批量获取订单信息（核心查询函数）
    /// @param orderIds 订单 ID 列表
    /// @return 订单信息列表
    /// @dev 客户端通过事件获取订单 ID，然后批量查询订单详情
    function getOrders(uint256[] calldata orderIds) external view returns (Order[] memory) {
        Order[] memory result = new Order[](orderIds.length);
        for (uint256 i = 0; i < orderIds.length; i++) {
            result[i] = orders[orderIds[i]];
        }
        return result;
    }

    /// @notice 获取单个订单信息
    /// @param orderId 订单 ID
    /// @return 订单信息
    function getOrder(uint256 orderId) external view validOrder(orderId) returns (Order memory) {
        return orders[orderId];
    }

    /// @notice 计算成交所需资产
    /// @param orderId 订单 ID
    /// @param fillAmount 成交数量
    /// @return requiredAsset 所需资产数量（ETH 为 wei，Token 为最小单位）
    function calculateFillCost(
        uint256 orderId,
        uint256 fillAmount
    ) external view validOrder(orderId) returns (uint256 requiredAsset) {
        Order memory order = orders[orderId];
        uint256 remainingAmount = order.amount - order.filledAmount;
        uint256 executedAmount = fillAmount > remainingAmount ? remainingAmount : fillAmount;
        
        // 使用代币实际精度计算
        uint8 decimals = tokenDecimals[order.token];
        uint256 decimalsFactor = 10 ** decimals;
        requiredAsset = (order.price * executedAmount) / decimalsFactor;
    }

    /// @notice 获取订单剩余数量
    /// @param orderId 订单 ID
    /// @return 剩余数量
    function getRemainingAmount(uint256 orderId) external view validOrder(orderId) returns (uint256) { 
        Order memory order = orders[orderId];
        return order.amount - order.filledAmount;
    }

    // ============ Token 订单查询接口 ============

    /// @notice 获取指定 Token 的买单 ID 列表
    /// @param token ERC20 代币地址
    /// @return 买单 ID 列表
    function getBuyOrderIdsByToken(address token) external view allowedToken(token) returns (uint256[] memory) {
        return buyOrderIds[token];
    }

    /// @notice 获取指定 Token 的卖单 ID 列表
    /// @param token ERC20 代币地址
    /// @return 卖单 ID 列表
    function getSellOrderIdsByToken(address token) external view allowedToken(token) returns (uint256[] memory) {
        return sellOrderIds[token];
    }

    /// @notice 获取指定 Token 的活跃买单列表（带分页，按价格从高到低排序）
    /// @param token ERC20 代币地址
    /// @param offset 起始偏移量
    /// @param limit 返回数量限制
    /// @return 活跃买单列表
    function getActiveBuyOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = buyPrices[token];
        
        // 第一步：收集所有活跃订单 ID
        uint256[] memory allOrderIds = new uint256[](0);
        
        // 遍历价格列表，从高到低
        for (uint256 i = 0; i < prices.length; i++) {
            uint256 price = prices[i];
            uint256[] storage ordersAtPrice = buyOrdersByPrice[token][price];
            
            // 遍历该价格下的所有订单
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                uint256 orderId = ordersAtPrice[j];
                Order storage order = orders[orderId];
                
                // 只添加活跃订单
                if (order.status == OrderStatus.ACTIVE) {
                    // 扩展数组并添加订单 ID
                    uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                    for (uint256 k = 0; k < allOrderIds.length; k++) {
                        temp[k] = allOrderIds[k];
                    }
                    temp[allOrderIds.length] = orderId;
                    allOrderIds = temp;
                }
            }
        }
        
        // 第二步：应用分页
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) {
            endIndex = allOrderIds.length;
        }
        if (startIndex >= endIndex) {
            return new Order[](0);
        }
        
        // 第三步：创建结果数组
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) {
            result[i - startIndex] = orders[allOrderIds[i]];
        }
        
        return result;
    }

    /// @notice 获取指定 Token 的活跃卖单列表（带分页，按价格从低到高排序）
    /// @param token ERC20 代币地址
    /// @param offset 起始偏移量
    /// @param limit 返回数量限制
    /// @return 活跃卖单列表
    function getActiveSellOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = sellPrices[token];
        
        // 第一步：收集所有活跃订单 ID
        uint256[] memory allOrderIds = new uint256[](0);
        
        // 遍历价格列表，从低到高
        for (uint256 i = 0; i < prices.length; i++) {
            uint256 price = prices[i];
            uint256[] storage ordersAtPrice = sellOrdersByPrice[token][price];
            
            // 遍历该价格下的所有订单
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                uint256 orderId = ordersAtPrice[j];
                Order storage order = orders[orderId];
                
                // 只添加活跃订单
                if (order.status == OrderStatus.ACTIVE) {
                    // 扩展数组并添加订单 ID
                    uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                    for (uint256 k = 0; k < allOrderIds.length; k++) {
                        temp[k] = allOrderIds[k];
                    }
                    temp[allOrderIds.length] = orderId;
                    allOrderIds = temp;
                }
            }
        }
        
        // 第二步：应用分页
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) {
            endIndex = allOrderIds.length;
        }
        if (startIndex >= endIndex) {
            return new Order[](0);
        }
        
        // 第三步：创建结果数组
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) {
            result[i - startIndex] = orders[allOrderIds[i]];
        }
        
        return result;
    }

    /// @notice 获取指定 Token 的所有买单列表（带分页，按价格从高到低排序）
    /// @param token ERC20 代币地址
    /// @param offset 起始偏移量
    /// @param limit 返回数量限制
    /// @return 买单列表
    function getAllBuyOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = buyPrices[token];
        
        // 第一步：收集所有订单 ID
        uint256[] memory allOrderIds = new uint256[](0);
        
        // 遍历价格列表，从高到低
        for (uint256 i = 0; i < prices.length; i++) {
            uint256 price = prices[i];
            uint256[] storage ordersAtPrice = buyOrdersByPrice[token][price];
            
            // 遍历该价格下的所有订单
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                // 扩展数组并添加订单 ID
                uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                for (uint256 k = 0; k < allOrderIds.length; k++) {
                    temp[k] = allOrderIds[k];
                }
                temp[allOrderIds.length] = ordersAtPrice[j];
                allOrderIds = temp;
            }
        }
        
        // 第二步：应用分页
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) {
            endIndex = allOrderIds.length;
        }
        if (startIndex >= endIndex) {
            return new Order[](0);
        }
        
        // 第三步：创建结果数组
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) {
            result[i - startIndex] = orders[allOrderIds[i]];
        }
        
        return result;
    }

    /// @notice 获取指定 Token 的所有卖单列表（带分页，按价格从低到高排序）
    /// @param token ERC20 代币地址
    /// @param offset 起始偏移量
    /// @param limit 返回数量限制
    /// @return 卖单列表
    function getAllSellOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = sellPrices[token];
        
        // 第一步：收集所有订单 ID
        uint256[] memory allOrderIds = new uint256[](0);
        
        // 遍历价格列表，从低到高
        for (uint256 i = 0; i < prices.length; i++) {
            uint256 price = prices[i];
            uint256[] storage ordersAtPrice = sellOrdersByPrice[token][price];
            
            // 遍历该价格下的所有订单
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                // 扩展数组并添加订单 ID
                uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                for (uint256 k = 0; k < allOrderIds.length; k++) {
                    temp[k] = allOrderIds[k];
                }
                temp[allOrderIds.length] = ordersAtPrice[j];
                allOrderIds = temp;
            }
        }
        
        // 第二步：应用分页
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) {
            endIndex = allOrderIds.length;
        }
        if (startIndex >= endIndex) {
            return new Order[](0);
        }
        
        // 第三步：创建结果数组
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) {
            result[i - startIndex] = orders[allOrderIds[i]];
        }
        
        return result;
    }

    /// @notice 获取指定用户的所有订单（所有 Token）
    /// @param maker 用户地址
    /// @param orderType 订单类型（可选，0=BUY, 1=SELL, 默认返回所有类型）
    /// @param offset 起始偏移量
    /// @param limit 返回数量限制
    /// @return 用户的所有订单
    function getOrdersByUser(
        address maker,
        OrderType orderType,
        uint256 offset,
        uint256 limit
    ) external view returns (Order[] memory) {
        uint256[] storage userOrderIds = userOrders[maker];
        
        // 第一步：收集所有有效订单 ID
        uint256[] memory validOrderIds = new uint256[](0);
        
        // 遍历用户的所有订单 ID，过滤出有效订单
        for (uint256 i = 0; i < userOrderIds.length; i++) {
            uint256 orderId = userOrderIds[i];
            Order storage order = orders[orderId];
            // 过滤条件：订单状态不是取消状态，且订单类型匹配（如果指定了类型）
            if (order.status != OrderStatus.CANCELLED && 
                (orderType == OrderType.BUY && order.orderType == OrderType.BUY || 
                 orderType == OrderType.SELL && order.orderType == OrderType.SELL)) {
                // 扩展数组并添加订单 ID
                uint256[] memory temp = new uint256[](validOrderIds.length + 1);
                for (uint256 k = 0; k < validOrderIds.length; k++) {
                    temp[k] = validOrderIds[k];
                }
                temp[validOrderIds.length] = orderId;
                validOrderIds = temp;
            }
        }
        
        // 第二步：应用分页
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > validOrderIds.length) {
            endIndex = validOrderIds.length;
        }
        if (startIndex >= endIndex) {
            return new Order[](0);
        }
        
        // 第三步：创建结果数组
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) {
            result[i - startIndex] = orders[validOrderIds[i]];
        }
        
        return result;
    }

    /// @notice 获取指定 Token 的指定用户的订单列表
    /// @param token ERC20 代币地址
    /// @param maker 用户地址
    /// @param orderType 订单类型（0=BUY, 1=SELL）
    /// @param offset 起始偏移量
    /// @param limit 返回数量限制
    /// @return 用户在指定 Token 的订单列表
    function getOrdersByTokenAndUser(
        address token,
        address maker,
        OrderType orderType,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage userOrderIds = userOrders[maker];
        
        // 第一步：收集所有属于该用户的指定 Token 有效订单 ID
        uint256[] memory validOrderIds = new uint256[](0);
        
        // 遍历用户的所有订单 ID，过滤出指定 Token 和类型的有效订单
        for (uint256 i = 0; i < userOrderIds.length; i++) {
            uint256 orderId = userOrderIds[i];
            Order storage order = orders[orderId];
            // 过滤条件：订单状态不是取消状态，且token匹配，且订单类型匹配
            if (order.token == token && 
                order.status != OrderStatus.CANCELLED && 
                (orderType == OrderType.BUY && order.orderType == OrderType.BUY || 
                 orderType == OrderType.SELL && order.orderType == OrderType.SELL)) {
                // 扩展数组并添加订单 ID
                uint256[] memory temp = new uint256[](validOrderIds.length + 1);
                for (uint256 k = 0; k < validOrderIds.length; k++) {
                    temp[k] = validOrderIds[k];
                }
                temp[validOrderIds.length] = orderId;
                validOrderIds = temp;
            }
        }
        
        // 第二步：应用分页
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > validOrderIds.length) {
            endIndex = validOrderIds.length;
        }
        if (startIndex >= endIndex) {
            return new Order[](0);
        }
        
        // 第三步：创建结果数组
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) {
            result[i - startIndex] = orders[validOrderIds[i]];
        }
        
        return result;
    }

    // ============ 接收 ETH ============

    /// @notice 接收 ETH
    receive() external payable {}
}